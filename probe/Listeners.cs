using System.Diagnostics;
using System.Diagnostics.Tracing;
using System.Runtime.CompilerServices;
using System.Text.Json;

namespace Ide.Probe;

// What the program says without being traced: its logs (through the EventSource logger every default host
// adds), every exception as it is thrown (also the ones that are caught and swallowed), and its outgoing HTTP
// (through HttpClient's DiagnosticListener). Each is sent in the async flow it happened in, so it knows which
// traced call it was part of.
static class Listeners
{
    static LogListener? logs;

    public static void Start()
    {
        logs = new LogListener();
        AppDomain.CurrentDomain.FirstChanceException += (_, e) => Exceptions.Thrown(e.Exception);
        DiagnosticListener.AllListeners.Subscribe(new Observer<DiagnosticListener>(listener =>
        {
            if (listener.Name == "HttpHandlerDiagnosticListener")
                listener.Subscribe(new Http());
        }));
    }
}

static class Exceptions
{
    // A program that throws in a loop should not flood the IDE.
    const int PerSecond = 200;
    static long second;
    static int count;

    // An exception that bubbles up through awaits is thrown again at every level: it is reported once.
    static readonly ConditionalWeakTable<Exception, object> reported = new();

    public static void Thrown(Exception exception)
    {
        if (Hooks.Busy || reported.TryGetValue(exception, out _))
            return;
        reported.AddOrUpdate(exception, exception);
        var now = Clock.Stopwatch.ElapsedMilliseconds / 1000;
        if (Interlocked.Exchange(ref second, now) != now)
            Interlocked.Exchange(ref count, 0);
        if (Interlocked.Increment(ref count) > PerSecond)
            return;

        Hooks.SendInContext(w =>
        {
            w.WriteString("k", "exception");
            w.WriteString("type", exception.GetType().FullName);
            w.WriteString("message", exception.Message);
            if (exception.TargetSite is { DeclaringType: { } type } site)
            {
                w.WritePropertyName("at");
                w.WriteStartObject();
                w.WriteString("type", type.FullName);
                // Thrown in the body of a traced method, which the IDE moved to Name__ide.
                w.WriteString("member", site.Name.EndsWith("__ide") ? site.Name[..^5] : site.Name);
                w.WriteEndObject();
            }
        });
    }
}

sealed class LogListener : EventListener
{
    static readonly string[] Levels = ["Trace", "Debug", "Information", "Warning", "Error", "Critical", "None"];

    protected override void OnEventSourceCreated(EventSource source)
    {
        // Keyword 8 is JsonMessage: the template and the values apart, not only the formatted text.
        if (source.Name == "Microsoft-Extensions-Logging")
            EnableEvents(source, EventLevel.Verbose, (EventKeywords)8);
    }

    protected override void OnEventWritten(EventWrittenEventArgs e)
    {
        if (e.EventName != "MessageJson" || e.Payload == null || e.PayloadNames == null || Hooks.Busy)
            return;

        string? Get(string name)
        {
            var i = e.PayloadNames.IndexOf(name);
            return i >= 0 ? e.Payload[i]?.ToString() : null;
        }

        var level = int.TryParse(Get("Level"), out var l) && l >= 0 && l < Levels.Length ? Levels[l] : "Information";
        var arguments = Get("ArgumentsJson");
        var exception = Get("ExceptionJson");

        Hooks.SendInContext(w =>
        {
            w.WriteString("k", "log");
            w.WriteString("level", level);
            w.WriteString("category", Get("LoggerName"));

            string? template = null;
            var values = new Dictionary<string, string?>();
            if (!string.IsNullOrEmpty(arguments))
            {
                using var document = JsonDocument.Parse(arguments);
                foreach (var property in document.RootElement.EnumerateObject())
                {
                    var text = property.Value.ValueKind == JsonValueKind.String ? property.Value.GetString() : property.Value.GetRawText();
                    if (property.Name == "{OriginalFormat}")
                        template = text;
                    else
                        values[property.Name] = text;
                }
            }
            w.WriteString("template", template ?? "");
            w.WritePropertyName("values");
            w.WriteStartObject();
            foreach (var (name, value) in values)
                w.WriteString(name, value);
            w.WriteEndObject();

            var message = Get("FormattedMessage") ?? Format(template, values);
            if (!string.IsNullOrEmpty(exception) && exception != "{}")
                message += $" {exception}";
            w.WriteString("message", message);
        });
    }

    static string Format(string? template, Dictionary<string, string?> values)
    {
        if (template == null)
            return string.Join(", ", values.Select(v => $"{v.Key}={v.Value}"));
        foreach (var (name, value) in values)
            template = System.Text.RegularExpressions.Regex.Replace(template, $@"\{{{System.Text.RegularExpressions.Regex.Escape(name)}(?:[,:][^}}]*)?\}}", (value ?? "null").Replace("$", "$$"));
        return template;
    }
}

// HttpClient's DiagnosticListener: a request when it goes out, its response, or the exception it ended in.
// Request bodies that are already in memory (string, bytes, form) are sent along; response bodies not yet.
sealed class Http : IObserver<KeyValuePair<string, object?>>
{
    static readonly HashSet<string> Secret = new(StringComparer.OrdinalIgnoreCase)
    {
        "Authorization", "Proxy-Authorization", "Cookie", "Set-Cookie", "api-key", "x-api-key", "Ocp-Apim-Subscription-Key", "x-functions-key",
    };

    static readonly ConditionalWeakTable<HttpRequestMessage, string> ids = new();
    // Requests that ended in an exception already said so; their Stop has no response to add.
    static readonly ConditionalWeakTable<HttpRequestMessage, object> failed = new();
    static long nextId;

    public void OnNext(KeyValuePair<string, object?> e)
    {
        try
        {
            switch (e.Key)
            {
                case "System.Net.Http.HttpRequestOut.Start":
                    if (Property(e.Value, "Request") is HttpRequestMessage request)
                        Request(request);
                    break;
                case "System.Net.Http.HttpRequestOut.Stop":
                    if (Property(e.Value, "Request") is HttpRequestMessage stopped)
                        Response(stopped, Property(e.Value, "Response") as HttpResponseMessage);
                    break;
                case "System.Net.Http.Exception":
                    if (Property(e.Value, "Request") is HttpRequestMessage failed && Property(e.Value, "Exception") is Exception exception)
                        Failed(failed, exception);
                    break;
            }
        }
        catch (Exception)
        {
            // Never in the way of the request.
        }
    }

    static void Request(HttpRequestMessage request)
    {
        var id = ids.GetValue(request, _ => Interlocked.Increment(ref nextId).ToString());
        var body = BufferedBody(request.Content);
        Hooks.SendInContext(w =>
        {
            w.WriteString("k", "http");
            w.WriteString("ph", "request");
            w.WriteString("id", id);
            w.WriteString("method", request.Method.Method);
            w.WriteString("url", request.RequestUri?.ToString());
            WriteHeaders(w, request.Headers, request.Content?.Headers);
        });
        if (body != null)
        {
            Hooks.SendInContext(w =>
            {
                w.WriteString("k", "http");
                w.WriteString("ph", "body");
                w.WriteString("id", id);
                w.WriteString("body", body);
            });
        }
    }

    static void Response(HttpRequestMessage request, HttpResponseMessage? response)
    {
        if (!ids.TryGetValue(request, out var id) || (response == null && failed.TryGetValue(request, out _)))
            return;
        Hooks.SendInContext(w =>
        {
            w.WriteString("k", "http");
            w.WriteString("ph", response == null ? "error" : "response");
            w.WriteString("id", id);
            if (response != null)
            {
                w.WriteNumber("status", (int)response.StatusCode);
                WriteHeaders(w, response.Headers, response.Content?.Headers);
            }
            else
            {
                w.WriteString("message", "no response");
            }
        });
    }

    static void Failed(HttpRequestMessage request, Exception exception)
    {
        var id = ids.GetValue(request, _ => Interlocked.Increment(ref nextId).ToString());
        failed.AddOrUpdate(request, request);
        Hooks.SendInContext(w =>
        {
            w.WriteString("k", "http");
            w.WriteString("ph", "error");
            w.WriteString("id", id);
            w.WriteString("message", $"{exception.GetType().Name}: {exception.Message}");
        });
    }

    // Only content that is in memory already: reading anything else would use up the stream the request sends.
    static string? BufferedBody(HttpContent? content)
    {
        if (content is not (StringContent or ByteArrayContent or FormUrlEncodedContent or ReadOnlyMemoryContent))
            return null;
        var text = content.ReadAsStringAsync().GetAwaiter().GetResult();
        return text.Length > 65536 ? text[..65536] : text;
    }

    static void WriteHeaders(Utf8JsonWriter w, System.Net.Http.Headers.HttpHeaders headers, System.Net.Http.Headers.HttpHeaders? content)
    {
        w.WritePropertyName("headers");
        w.WriteStartObject();
        foreach (var (name, values) in content == null ? headers : headers.Concat(content))
            w.WriteString(name, Secret.Contains(name) ? "***" : string.Join(", ", values));
        w.WriteEndObject();
    }

    static object? Property(object? payload, string name) => payload?.GetType().GetProperty(name)?.GetValue(payload);

    public void OnCompleted() { }
    public void OnError(Exception error) { }
}

sealed class Observer<T>(Action<T> next) : IObserver<T>
{
    public void OnNext(T value) => next(value);
    public void OnCompleted() { }
    public void OnError(Exception error) { }
}
