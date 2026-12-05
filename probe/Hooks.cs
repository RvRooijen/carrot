using System.Buffers;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Reflection;
using System.Text;
using System.Text.Json;

namespace Ide.Probe;

// What the rewritten methods call. The IDE wraps a traced method M: the original body moves to a private copy,
// and M becomes
//
//     var token = Hooks.Enter(id, this, new object[] { args });
//     try { try { result = M__ide(args); } catch (Exception e) { Hooks.Fail(token, e); throw; } }
//     finally { Hooks.Leave(token); }
//     return Hooks.Exit(token, result);
//
// Enter makes the call the current one in its async flow, so what happens inside it (deeper traced calls, logs,
// exceptions, HTTP) knows its parent. Exit of a method that returns a Task reports when the Task completes.
public static class Hooks
{
    static Config config = new();
    static IEventSink? sink;
    static long nextCallId;

    static readonly AsyncLocal<Frame?> current = new();

    // Set while the probe itself runs (taking a snapshot can call property getters, which can throw or call
    // traced code): nothing that happens then is reported.
    [ThreadStatic] static bool busy;

    public static void Start(Config configuration, IEventSink? eventSink)
    {
        config = configuration;
        sink = eventSink;
        if (sink == null)
            return;

        Send(w =>
        {
            w.WriteString("k", "hello");
            w.WriteString("project", config.Project);
            w.WriteNumber("pid", Environment.ProcessId);
        });
        Listeners.Start();
    }

    // For the tests: the methods and where events go, without a startup hook.
    public static void StartForTests(Config configuration, IEventSink eventSink)
    {
        config = configuration;
        sink = eventSink;
        current.Value = null;
    }

    internal sealed class Frame
    {
        public long CallId;
        public MethodConfig? Method;
        public int MethodId;
        public Frame? Parent;
        public bool Emit;
        public object? Self;
        public int Dropped;
    }

    public static object Enter(int method, object? self, object?[]? args)
    {
        var parent = current.Value;
        var frame = new Frame { Parent = parent, MethodId = method, Self = self };
        current.Value = frame;
        if (sink == null || busy || !config.Methods.TryGetValue(method, out var m))
            return frame;

        frame.Method = m;
        if (!m.Emit || !Admit(m, out frame.Dropped))
            return frame;

        frame.Emit = true;
        frame.CallId = Interlocked.Increment(ref nextCallId);
        Guarded(() => Send(w =>
        {
            WriteTraceHeader(w, frame, "enter");
            if (frame.Dropped > 0)
                w.WriteNumber("dropped", frame.Dropped);
            if (args != null && m.Args != Capture.None)
            {
                w.WritePropertyName("args");
                w.WriteStartObject();
                for (var i = 0; i < args.Length && i < m.Parameters.Length; i++)
                {
                    var name = m.Parameters[i];
                    if (m.Args == Capture.Names && !m.ArgNames.Contains(name))
                        continue;
                    w.WritePropertyName(name);
                    if (m.Args == Capture.Count)
                        Snapshot.WriteCount(w, args[i]);
                    else
                        Snapshot.Write(w, args[i], m);
                }
                w.WriteEndObject();
            }
            WriteState(w, frame, m);
        }));
        return frame;
    }

    // In the wrapper's finally: the call is no longer the current one in this flow.
    public static void Leave(object token)
    {
        if (token is Frame frame)
            current.Value = frame.Parent;
    }

    public static void Fail(object token, Exception exception)
    {
        if (token is not Frame { Emit: true } frame)
            return;
        Guarded(() => Send(w =>
        {
            WriteTraceHeader(w, frame, "exit");
            WriteError(w, exception);
            WriteState(w, frame, frame.Method!);
        }));
    }

    public static void ExitVoid(object token)
    {
        if (token is not Frame { Emit: true } frame)
            return;
        Guarded(() => Send(w =>
        {
            WriteTraceHeader(w, frame, "exit");
            WriteState(w, frame, frame.Method!);
        }));
    }

    public static T Exit<T>(object token, T value)
    {
        if (token is not Frame { Emit: true } frame)
            return value;

        try
        {
            switch (value)
            {
                case Task task:
                    task.ContinueWith(t => Completed(frame, t, typeof(T)), CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
                    return value;
                case ValueType when IsValueTask(typeof(T)):
                    return ExitValueTask(frame, value);
            }
        }
        catch (Exception)
        {
            return value;
        }

        Guarded(() => Send(w =>
        {
            WriteTraceHeader(w, frame, "exit");
            WriteResult(w, frame.Method!, value);
            WriteState(w, frame, frame.Method!);
        }));
        return value;
    }

    static bool IsValueTask(Type type) =>
        type == typeof(ValueTask) || (type.IsGenericType && type.GetGenericTypeDefinition() == typeof(ValueTask<>));

    // A ValueTask may only be awaited once, so the caller gets a new one over the same Task.
    static T ExitValueTask<T>(Frame frame, T value)
    {
        var boxed = (object)value!;
        var type = typeof(T);
        var completed = (bool)type.GetProperty("IsCompletedSuccessfully")!.GetValue(boxed)!;
        if (completed)
        {
            var result = type.IsGenericType ? type.GetProperty("Result")!.GetValue(boxed) : null;
            Guarded(() => Send(w =>
            {
                WriteTraceHeader(w, frame, "exit");
                if (type.IsGenericType)
                    WriteResult(w, frame.Method!, result);
                WriteState(w, frame, frame.Method!);
            }));
            return value;
        }

        var task = (Task)type.GetMethod("AsTask")!.Invoke(boxed, null)!;
        task.ContinueWith(t => Completed(frame, t, type), CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
        return (T)Activator.CreateInstance(type, task)!;
    }

    // declared: the return type as written. A Task<VoidTaskResult> behind an `async Task` has no result to show.
    static void Completed(Frame frame, Task task, Type declared)
    {
        Guarded(() => Send(w =>
        {
            WriteTraceHeader(w, frame, "exit");
            if (task.IsCanceled)
            {
                w.WriteBoolean("cancelled", true);
            }
            else if (task.IsFaulted)
            {
                var exception = task.Exception?.InnerExceptions.Count == 1 ? task.Exception.InnerException! : task.Exception!;
                WriteError(w, exception);
            }
            else if (declared.IsGenericType)
            {
                WriteResult(w, frame.Method!, task.GetType().GetProperty("Result")?.GetValue(task));
            }
            WriteState(w, frame, frame.Method!);
        }));
    }

    static void WriteTraceHeader(Utf8JsonWriter w, Frame frame, string phase)
    {
        w.WriteString("k", "trace");
        w.WriteNumber("m", frame.MethodId);
        w.WriteString("ph", phase);
        w.WriteNumber("c", frame.CallId);
        WriteContext(w, frame.Parent);
    }

    // The parent (nearest traced call that reports, in this async flow) and every call it is inside of.
    static void WriteContext(Utf8JsonWriter w, Frame? from)
    {
        for (var f = from; f != null; f = f.Parent)
        {
            if (f.Emit)
            {
                w.WriteNumber("p", f.CallId);
                break;
            }
        }
        if (from == null)
            return;
        w.WritePropertyName("s");
        w.WriteStartArray();
        var count = 0;
        for (var f = from; f != null && count < 32; f = f.Parent, count++)
            w.WriteNumberValue(f.MethodId);
        w.WriteEndArray();
    }

    static void WriteResult(Utf8JsonWriter w, MethodConfig m, object? value)
    {
        if (m.Result == "none")
            return;
        w.WritePropertyName("result");
        if (m.Result == "count")
            Snapshot.WriteCount(w, value);
        else
            Snapshot.Write(w, value, m);
    }

    static void WriteError(Utf8JsonWriter w, Exception exception)
    {
        w.WritePropertyName("error");
        w.WriteStartObject();
        w.WriteString("type", exception.GetType().FullName);
        w.WriteString("message", exception.Message);
        w.WriteEndObject();
    }

    // Fields of this and static fields of the traced type.
    static void WriteState(Utf8JsonWriter w, Frame frame, MethodConfig m)
    {
        if (m.Self.Length > 0 && frame.Self != null)
        {
            w.WritePropertyName("self");
            w.WriteStartObject();
            foreach (var name in m.Self)
            {
                w.WritePropertyName(name);
                Snapshot.Write(w, Member(frame.Self.GetType(), frame.Self, name, BindingFlags.Instance), m);
            }
            w.WriteEndObject();
        }
        if (m.Statics.Length > 0)
        {
            var type = frame.Self?.GetType() ?? FindType(m.Type);
            if (type == null)
                return;
            w.WritePropertyName("statics");
            w.WriteStartObject();
            foreach (var name in m.Statics)
            {
                w.WritePropertyName(name);
                Snapshot.Write(w, Member(type, null, name, BindingFlags.Static), m);
            }
            w.WriteEndObject();
        }
    }

    static readonly ConcurrentDictionary<string, Type?> types = new();

    static Type? FindType(string name) => types.GetOrAdd(name, n =>
        AppDomain.CurrentDomain.GetAssemblies().Select(a => a.GetType(n, false)).FirstOrDefault(t => t != null));

    // A field, or a property when there is no field by that name; walks up to base classes.
    static object? Member(Type type, object? target, string name, BindingFlags kind)
    {
        const BindingFlags access = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;
        for (var t = type; t != null; t = t.BaseType)
        {
            if (t.GetField(name, access | kind) is { } field)
                return field.GetValue(target);
            if (t.GetProperty(name, access | kind) is { } property && property.GetIndexParameters().Length == 0)
                return property.GetValue(target);
        }
        return "<no such member>";
    }

    // perSecond: within each second at most that many calls report; the next one that does tells how many
    // were left out.
    static readonly ConcurrentDictionary<int, Rate> rates = new();

    sealed class Rate
    {
        public long Second;
        public int Count;
        public int Dropped;
    }

    static bool Admit(MethodConfig m, out int dropped)
    {
        dropped = 0;
        if (m.PerSecond <= 0)
            return true;
        var rate = rates.GetOrAdd(m.Id, _ => new Rate());
        lock (rate)
        {
            var second = Clock.Stopwatch.ElapsedMilliseconds / 1000;
            if (second != rate.Second)
            {
                rate.Second = second;
                rate.Count = 0;
            }
            if (rate.Count >= m.PerSecond)
            {
                rate.Dropped++;
                return false;
            }
            rate.Count++;
            dropped = rate.Dropped;
            rate.Dropped = 0;
            return true;
        }
    }

    // For the listeners: the call that is going on in this async flow, if any.
    internal static void SendInContext(Action<Utf8JsonWriter> write)
    {
        if (sink == null || busy)
            return;
        var frame = current.Value;
        Guarded(() => Send(w =>
        {
            write(w);
            WriteContext(w, frame);
        }));
    }

    internal static bool Busy => busy;

    static void Guarded(Action action)
    {
        if (busy)
            return;
        busy = true;
        try
        {
            action();
        }
        catch (Exception)
        {
            // A snapshot that cannot be taken is no reason to disturb the program.
        }
        finally
        {
            busy = false;
        }
    }

    static void Send(Action<Utf8JsonWriter> write)
    {
        if (sink == null)
            return;
        var buffer = new ArrayBufferWriter<byte>(256);
        using (var w = new Utf8JsonWriter(buffer, new JsonWriterOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }))
        {
            w.WriteStartObject();
            w.WriteNumber("t", Clock.Now());
            write(w);
            w.WriteEndObject();
        }
        sink.Send(Encoding.UTF8.GetString(buffer.WrittenSpan));
    }
}

// Milliseconds since 1970 with the precision of a Stopwatch, so the IDE can line events up with the run.
static class Clock
{
    public static readonly Stopwatch Stopwatch = Stopwatch.StartNew();
    static readonly double start = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    public static double Now() => Math.Round(start + Stopwatch.Elapsed.TotalMilliseconds, 2);
}
