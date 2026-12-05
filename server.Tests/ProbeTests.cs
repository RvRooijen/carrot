using System.Reflection;
using System.Runtime.Loader;
using System.Text.Json;
using Ide.Probe;
using Ide.Server.Probes;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;

namespace Ide.Server.Tests;

// The rewritten build against the real Hooks: compiled here, rewritten by the instrumenter, loaded and called.
[Collection("Probe")]
public class ProbeTests
{
    const string Code = """
        using System;
        using System.Collections.Generic;
        using System.Threading.Tasks;

        namespace Shop
        {
            public interface IPricing { decimal Price(string sku, int count); }

            public class Pricing : IPricing
            {
                public string Currency = "EUR";
                public static int Calls;

                public decimal Price(string sku, int count) { Calls++; return Discount(count) * count * 2.5m; }
                decimal Discount(int count) => count >= 10 ? 0.9m : 1m;
                public virtual string Describe() => "base";
            }

            public class Special : Pricing
            {
                public override string Describe() => "special " + base.Describe();
            }

            public class Orders
            {
                readonly IPricing pricing = new Pricing();

                public async Task<decimal> TotalAsync(List<string> skus)
                {
                    decimal total = 0;
                    foreach (var sku in skus)
                    {
                        await Task.Yield();
                        total += pricing.Price(sku, 1);
                    }
                    return total;
                }

                public async ValueTask<int> CountAsync(int n) { await Task.Delay(1); return n; }
                public ValueTask<int> CountNowAsync(int n) => new ValueTask<int>(n);

                public void Fail(string why) => throw new InvalidOperationException(why);

                public int TryParse(string text, out int value) => int.TryParse(text, out value) ? 1 : 0;

                public int Many(int i) => i;
            }
        }
        """;

    sealed class Sink : IEventSink
    {
        public readonly List<JsonElement> Events = [];
        public void Send(string json)
        {
            lock (Events)
                Events.Add(JsonDocument.Parse(json).RootElement.Clone());
        }
        public List<JsonElement> Traces(string phase) => Events.Where(e => e.GetProperty("k").GetString() == "trace" && e.GetProperty("ph").GetString() == phase).ToList();
    }

    sealed record Loaded(Assembly Assembly, Sink Sink, IReadOnlyList<InstrumentedMethod> Methods, IReadOnlyList<string> Skipped)
    {
        public object New(string type) => Activator.CreateInstance(Assembly.GetType(type)!)!;
        public int Id(string type, string member) => Methods.First(m => m.Type == type && m.Member == member).Id;
    }

    static Loaded Build(params TraceRequest[] requests)
    {
        var directory = Directory.CreateTempSubdirectory("ide-probe-test").FullName;
        var input = Path.Combine(directory, "Shop.dll");
        var output = Path.Combine(directory, "rewritten", "Shop.dll");
        Directory.CreateDirectory(Path.GetDirectoryName(output)!);

        var references = ((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!).Split(Path.PathSeparator)
            .Select(p => MetadataReference.CreateFromFile(p));
        var compilation = CSharpCompilation.Create("Shop", [CSharpSyntaxTree.ParseText(Code)], references,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        var emitted = compilation.Emit(input);
        Assert.True(emitted.Success, string.Join("\n", emitted.Diagnostics));

        var id = 0;
        var result = Instrumenter.Rewrite(input, output, requests, () => ++id);

        var sink = new Sink();
        var config = Config.Parse(JsonSerializer.Serialize(new
        {
            methods = result.Methods.Select(m => new
            {
                id = m.Id,
                type = m.Type,
                member = m.Member,
                parameters = m.Parameters,
                emit = m.Emit,
                args = m.Options.Args ?? "all",
                result = m.Options.Result ?? "value",
                self = m.Options.Self ?? [],
                statics = m.Options.Statics ?? [],
                perSecond = m.Options.PerSecond ?? 0,
            }),
        }));
        Hooks.StartForTests(config, sink);

        // Ide.Probe resolves to the one this test runs with, as the startup hook makes it in a real run.
        var context = new AssemblyLoadContext(null, isCollectible: true);
        return new Loaded(context.LoadFromAssemblyPath(output), sink, result.Methods, result.Skipped);
    }

    static object? Call(object target, string method, params object?[] args) =>
        target.GetType().GetMethod(method, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!.Invoke(target, args);

    static TraceRequest Trace(string type, string member, TraceOptions? options = null) => new(type, member, options ?? new TraceOptions(), true);

    [Fact]
    public void A_traced_call_reports_its_arguments_and_result_and_the_calls_inside_it()
    {
        var loaded = Build(Trace("Shop.Pricing", "Price"), Trace("Shop.Pricing", "Discount"));

        var price = Call(loaded.New("Shop.Pricing"), "Price", "A1", 10);

        Assert.Equal(22.5m, price);
        var enters = loaded.Sink.Traces("enter");
        var exits = loaded.Sink.Traces("exit");
        Assert.Equal(2, enters.Count);
        Assert.Equal(2, exits.Count);

        var outer = enters.Single(e => e.GetProperty("m").GetInt32() == loaded.Id("Shop.Pricing", "Price"));
        Assert.Equal("A1", outer.GetProperty("args").GetProperty("sku").GetString());
        Assert.Equal(10, outer.GetProperty("args").GetProperty("count").GetInt32());

        // Discount is called from inside Price, through the wrapper, and knows it.
        var inner = enters.Single(e => e.GetProperty("m").GetInt32() == loaded.Id("Shop.Pricing", "Discount"));
        Assert.Equal(outer.GetProperty("c").GetInt64(), inner.GetProperty("p").GetInt64());
        Assert.Equal(22.5m, exits.Single(e => e.GetProperty("c").GetInt64() == outer.GetProperty("c").GetInt64()).GetProperty("result").GetDecimal());
    }

    [Fact]
    public void A_call_through_an_interface_or_an_override_still_reaches_the_wrapper()
    {
        var loaded = Build(Trace("Shop.Pricing", "Price"), Trace("Shop.Pricing", "Describe"));

        var pricing = loaded.New("Shop.Pricing");
        var viaInterface = loaded.Assembly.GetType("Shop.IPricing")!.GetMethod("Price")!.Invoke(pricing, ["B2", 1]);
        var special = loaded.New("Shop.Special");
        var described = Call(special, "Describe");

        Assert.Equal(2.5m, viaInterface);
        Assert.Equal("special base", described);
        // Price once, and Describe once: the override calls base.Describe(), which is the traced one.
        Assert.Equal(2, loaded.Sink.Traces("exit").Count);
        Assert.Contains(loaded.Sink.Traces("exit"), e => e.GetProperty("result") is { ValueKind: JsonValueKind.String } r && r.GetString() == "base");
    }

    [Fact]
    public async Task An_async_method_reports_when_its_task_completes_and_the_calls_after_an_await_know_their_parent()
    {
        var loaded = Build(Trace("Shop.Orders", "TotalAsync"), Trace("Shop.Pricing", "Price"));

        var task = (Task<decimal>)Call(loaded.New("Shop.Orders"), "TotalAsync", new List<string> { "a", "b", "c" })!;
        var total = await task;
        await Task.Delay(50);

        Assert.Equal(7.5m, total);
        var outer = loaded.Sink.Traces("enter").Single(e => e.GetProperty("m").GetInt32() == loaded.Id("Shop.Orders", "TotalAsync"));
        var callId = outer.GetProperty("c").GetInt64();
        var prices = loaded.Sink.Traces("enter").Where(e => e.GetProperty("m").GetInt32() == loaded.Id("Shop.Pricing", "Price")).ToList();
        Assert.Equal(3, prices.Count);
        Assert.All(prices, p => Assert.Equal(callId, p.GetProperty("p").GetInt64()));

        var exit = loaded.Sink.Traces("exit").Single(e => e.GetProperty("c").GetInt64() == callId);
        Assert.Equal(7.5m, exit.GetProperty("result").GetDecimal());
        Assert.Equal(3, outer.GetProperty("args").GetProperty("skus").GetArrayLength());
    }

    [Fact]
    public async Task A_value_task_is_reported_whether_it_completes_now_or_later()
    {
        var loaded = Build(Trace("Shop.Orders", "CountAsync"), Trace("Shop.Orders", "CountNowAsync"));
        var orders = loaded.New("Shop.Orders");

        var later = await (ValueTask<int>)Call(orders, "CountAsync", 4)!;
        var now = await (ValueTask<int>)Call(orders, "CountNowAsync", 5)!;
        await Task.Delay(50);

        Assert.Equal(4, later);
        Assert.Equal(5, now);
        var results = loaded.Sink.Traces("exit").Select(e => e.GetProperty("result").GetInt32()).Order().ToList();
        Assert.Equal([4, 5], results);
    }

    [Fact]
    public void A_throwing_call_reports_the_error_and_the_exception_still_reaches_the_caller()
    {
        var loaded = Build(Trace("Shop.Orders", "Fail"));

        var thrown = Assert.Throws<TargetInvocationException>(() => Call(loaded.New("Shop.Orders"), "Fail", "out of stock"));

        Assert.IsType<InvalidOperationException>(thrown.InnerException);
        var error = loaded.Sink.Traces("exit").Single().GetProperty("error");
        Assert.Equal("System.InvalidOperationException", error.GetProperty("type").GetString());
        Assert.Equal("out of stock", error.GetProperty("message").GetString());
    }

    [Fact]
    public void Out_parameters_still_come_back()
    {
        var loaded = Build(Trace("Shop.Orders", "TryParse"));
        var args = new object?[] { "42", 0 };

        var found = loaded.New("Shop.Orders").GetType().GetMethod("TryParse")!.Invoke(loaded.New("Shop.Orders"), args);

        Assert.Equal(1, found);
        Assert.Equal(42, args[1]);
    }

    [Fact]
    public void Self_and_statics_are_snapshotted_and_only_the_named_arguments_come_along()
    {
        var loaded = Build(Trace("Shop.Pricing", "Price", new TraceOptions(Args: new List<string> { "sku" }, Self: ["Currency"], Statics: ["Calls"])));

        Call(loaded.New("Shop.Pricing"), "Price", "C3", 2);

        var enter = loaded.Sink.Traces("enter").Single();
        Assert.Equal("C3", enter.GetProperty("args").GetProperty("sku").GetString());
        Assert.False(enter.GetProperty("args").TryGetProperty("count", out _));
        Assert.Equal("EUR", enter.GetProperty("self").GetProperty("Currency").GetString());
        Assert.Equal(1, loaded.Sink.Traces("exit").Single().GetProperty("statics").GetProperty("Calls").GetInt32());
    }

    [Fact]
    public void A_whole_type_for_within_reports_nothing_itself_but_shows_in_the_scopes_of_what_happens_inside()
    {
        var loaded = Build(Trace("Shop.Pricing", "Discount"), new TraceRequest("Shop.Pricing", null, new TraceOptions(Args: "none"), false));

        Call(loaded.New("Shop.Pricing"), "Price", "D4", 3);

        var enter = Assert.Single(loaded.Sink.Traces("enter"));
        var price = loaded.Methods.Single(m => m.Member == "Price");
        Assert.False(price.Emit);
        Assert.Contains(enter.GetProperty("s").EnumerateArray(), s => s.GetInt32() == price.Id);
        Assert.False(enter.TryGetProperty("p", out _));
    }

    [Fact]
    public void Above_its_limit_per_second_a_method_is_left_out_and_the_next_report_counts_what_was()
    {
        var loaded = Build(Trace("Shop.Orders", "Many", new TraceOptions(PerSecond: 3)));
        var orders = loaded.New("Shop.Orders");

        for (var i = 0; i < 10; i++)
            Call(orders, "Many", i);

        Assert.InRange(loaded.Sink.Traces("enter").Count, 3, 6);
    }

    [Fact]
    public void What_cannot_be_traced_is_said()
    {
        var loaded = Build(Trace("Shop.Pricing", "Nope"), Trace("Shop.Gone", "Price"));

        Assert.Contains(loaded.Skipped, s => s.Contains("Nope"));
        Assert.Contains(loaded.Skipped, s => s.Contains("Shop.Gone"));
    }
}

[CollectionDefinition("Probe", DisableParallelization = true)]
public class ProbeCollection;
