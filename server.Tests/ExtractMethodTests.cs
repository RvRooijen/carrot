using Ide.Server.Refactoring;
using Ide.Server.Rpc;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Tests;

public class ExtractMethodTests
{
    static async Task<(ExtractMethodAnalysis Analysis, ExtractMethodResult Result, string After)> Extract(string code, string from, string to)
    {
        var test = TestCode.Create(code);
        var document = test.Document("Test.cs");
        var start = code.IndexOf(from, StringComparison.Ordinal);
        var end = code.IndexOf(to, start, StringComparison.Ordinal) + to.Length;
        var span = new TextSpan(start, end - start);

        var analysis = await ExtractMethod.AnalyzeAsync(document, span, CancellationToken.None);
        if (!analysis.Success)
            return (analysis, new ExtractMethodResult(false, analysis.Message, null, []), code);

        var request = new ExtractMethodRequest("Test.cs", span.Start, span.Length, "Extracted", analysis.Parameters.Select(p => p.Name).ToList(), "private", analysis.CanBeStatic, true);
        var result = await ExtractMethod.RunAsync(document, request, CancellationToken.None);
        var after = code;
        foreach (var edit in result.Edits.OrderByDescending(e => e.Start))
            after = after[..edit.Start] + edit.NewText + after[(edit.Start + edit.Length)..];
        return (analysis, result, after);
    }

    [Fact]
    public async Task A_variable_used_afterwards_comes_back_as_the_return_value()
    {
        var (analysis, _, after) = await Extract("""
            class C
            {
                int M(int a)
                {
                    var b = a * 2;
                    var c = b + 1;
                    return c;
                }
            }
            """, "var b", "b + 1;");

        Assert.Equal("int", analysis.ReturnType);
        Assert.Equal(["a"], analysis.Parameters.Select(p => p.Name));
        Assert.Contains("var c = Extracted(a);", after);
        Assert.Contains("return c;", after);
    }

    [Fact]
    public async Task An_expression_becomes_a_static_method_with_its_inputs_as_parameters()
    {
        var (analysis, result, after) = await Extract("""
            class C
            {
                int M(int a, int b) => a * b + 1;
            }
            """, "a * b", "a * b");

        Assert.True(analysis.CanBeStatic);
        Assert.Contains("private static int Extracted(int a, int b)", result.MethodText);
        Assert.Contains("=> Extracted(a, b) + 1;", after);
    }

    [Fact]
    public async Task Two_values_used_afterwards_come_back_as_a_tuple()
    {
        var (analysis, _, after) = await Extract("""
            class C
            {
                int M(int[] values)
                {
                    int even = 0;
                    int odd = 0;
                    foreach (var v in values)
                    {
                        if (v % 2 == 0) even++; else odd++;
                    }
                    return even - odd;
                }
            }
            """, "foreach", "odd++;\n        }");

        Assert.Equal("(int even, int odd)", analysis.ReturnType);
        Assert.Contains("(even, odd) = Extracted(values, even, odd);", after);
    }

    [Fact]
    public async Task Code_that_returns_is_called_with_return()
    {
        var (_, _, after) = await Extract("""
            class C
            {
                static string Label(int value)
                {
                    if (value < 0)
                        return "negative";
                    return "positive";
                }
            }
            """, "if (value", "\"positive\";");

        Assert.Contains("return Extracted(value);", after);
    }

    [Fact]
    public async Task Await_makes_it_async()
    {
        var (analysis, _, after) = await Extract("""
            using System.Threading.Tasks;
            class C
            {
                async Task<int> M()
                {
                    await Task.Delay(1);
                    var x = 1;
                    return x;
                }
            }
            """, "await Task.Delay", "var x = 1;");

        Assert.Equal("Task<int>", analysis.ReturnType);
        Assert.Contains("var x = await Extracted();", after);
    }

    [Fact]
    public async Task A_break_out_of_the_selection_is_refused()
    {
        var (analysis, _, _) = await Extract("""
            class C
            {
                void M(int[] values)
                {
                    foreach (var v in values)
                    {
                        if (v < 0) break;
                    }
                }
            }
            """, "if (v < 0)", "break;");

        Assert.False(analysis.Success);
    }

    [Fact]
    public async Task Half_a_statement_is_refused()
    {
        var (analysis, _, _) = await Extract("""
            class C
            {
                int M(int a) { var b = a * 2; return b; }
            }
            """, "b = a", "a *");

        Assert.False(analysis.Success);
    }
}

public class ExtractMethodAsWrittenTests
{
    [Fact]
    public async Task The_method_as_edited_in_the_preview_decides_name_and_parameter_order()
    {
        var code = """
            class C
            {
                int M(int a, int b)
                {
                    var c = a - b;
                    return c;
                }
            }
            """;
        var test = TestCode.Create(code);
        var start = code.IndexOf("var c", StringComparison.Ordinal);
        var length = code.IndexOf("a - b;", StringComparison.Ordinal) + "a - b;".Length - start;
        var written = "private static int Difference(int b, int a)\n{\n    var c = a - b;\n    return c;\n}";

        var result = await Ide.Server.Refactoring.ExtractMethod.RunAsync(
            test.Document("Test.cs"),
            new Ide.Server.Rpc.ExtractMethodRequest("Test.cs", start, length, "", ["a", "b"], "private", false, true, written),
            CancellationToken.None);

        var after = code;
        foreach (var edit in result.Edits.OrderByDescending(e => e.Start))
            after = after[..edit.Start] + edit.NewText + after[(edit.Start + edit.Length)..];
        Assert.True(result.Success, result.Message);
        Assert.Contains("var c = Difference(b, a);", after);
        Assert.Contains("private static int Difference(int b, int a)", after);
    }
}

public class ExtractMethodInPlaceTests
{
    [Fact]
    public async Task The_result_says_where_the_name_is_in_declaration_and_call()
    {
        var code = "class C\n{\n    void NewMethod() { }\n    int M(int a)\n    {\n        var b = a + 1;\n        return b;\n    }\n}\n";
        var test = TestCode.Create(code);
        var start = code.IndexOf("var b", StringComparison.Ordinal);
        var length = code.IndexOf("a + 1;", StringComparison.Ordinal) + "a + 1;".Length - start;

        var result = await Ide.Server.Refactoring.ExtractMethod.RunAsync(
            test.Document("Test.cs"),
            new Ide.Server.Rpc.ExtractMethodRequest("Test.cs", start, length, "NewMethod", ["a"], "private", true, true),
            CancellationToken.None);

        var after = code;
        foreach (var edit in result.Edits.OrderByDescending(e => e.Start))
            after = after[..edit.Start] + edit.NewText + after[(edit.Start + edit.Length)..];
        Assert.Equal(2, result.NameOffsets!.Count);
        Assert.All(result.NameOffsets, offset => Assert.Equal("NewMethod2", after.Substring(offset, "NewMethod2".Length)));
        var parameter = Assert.Single(result.ParameterOffsets!);
        Assert.Equal(2, parameter.Count);
        Assert.All(parameter, offset => Assert.Equal("a", after.Substring(offset, 1)));
    }
}
