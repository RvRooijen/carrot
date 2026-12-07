using Microsoft.CodeAnalysis;
using Ide.Server.Completion;
using Ide.Server.Editor;
using Ide.Server.Navigation;
using Ide.Server.Roslyn;
using Ide.Server.Triggers;

namespace Ide.Server.Tests;

public class EditorTests
{
    [Fact]
    public async Task Completion_after_a_dot_lists_the_members()
    {
        var test = TestCode.Create("""
            class Repository { public int Find(int id) => id; public void Save() { } }
            class C
            {
                void M(Repository repository) { repository.$$ }
            }
            """);

        var list = await new Completions().GetAsync(test.Document("Test.cs"), test.Marker("Test.cs"), ".", CancellationToken.None);

        Assert.Contains(list.Items, i => i.Label == "Find" && i.Kind == "method");
        Assert.Contains(list.Items, i => i.Label == "Save");
    }

    [Fact]
    public async Task Completing_a_type_from_another_namespace_adds_its_using()
    {
        var test = TestCode.Create("""
            class C
            {
                void M() { var b = new StringBui$$ }
            }
            """);
        var completions = new Completions();

        var list = await completions.GetAsync(test.Document("Test.cs"), test.Marker("Test.cs"), null, CancellationToken.None);
        var index = list.Items.ToList().FindIndex(i => i.Label == "StringBuilder");
        var details = await completions.DetailsAsync(list.ListId, index, CancellationToken.None);

        Assert.True(index >= 0);
        Assert.Contains(details.AdditionalEdits, e => e.NewText.Contains("using System.Text;"));
    }

    [Fact]
    public async Task Completing_an_extension_method_from_another_namespace_adds_its_using()
    {
        var test = TestCode.Create("""
            class C
            {
                void M(System.Collections.Generic.List<int> numbers) { numbers.Wher$$ }
            }
            """);
        var completions = new Completions();

        var list = await completions.GetAsync(test.Document("Test.cs"), test.Marker("Test.cs"), null, CancellationToken.None);
        var index = list.Items.ToList().FindIndex(i => i.Label == "Where");
        Assert.True(index >= 0);
        var details = await completions.DetailsAsync(list.ListId, index, CancellationToken.None);

        Assert.Contains(details.AdditionalEdits, e => e.NewText.Contains("using System.Linq;"));
    }

    [Fact]
    public async Task A_space_after_new_lists_the_type_that_fits()
    {
        var test = TestCode.Create("""
            class Repository { }
            class C
            {
                void M() { Repository repository = new $$ }
            }
            """);

        var list = await new Completions().GetAsync(test.Document("Test.cs"), test.Marker("Test.cs"), " ", CancellationToken.None);

        Assert.Contains(list.Items, i => i.Label == "Repository" && i.Preselect);
    }

    [Fact]
    public async Task A_space_between_statements_opens_no_list()
    {
        var test = TestCode.Create("""
            class C
            {
                void M() { var x = 1; $$ }
            }
            """);

        var list = await new Completions().GetAsync(test.Document("Test.cs"), test.Marker("Test.cs"), " ", CancellationToken.None);

        Assert.Empty(list.Items);
    }

    [Fact]
    public async Task Members_commit_on_punctuation_but_names_for_something_new_do_not()
    {
        var test = TestCode.Create(
            ("Member.cs", """
                class Store { public int Find(int id) => id; }
                class C { void M(Store store) { store.$$ } }
                """),
            ("Name.cs", """
                class Repository { }
                class D { void M() { Repository rep$$ } }
                """));
        var completions = new Completions();

        var members = await completions.GetAsync(test.Document("Member.cs"), test.Marker("Member.cs"), ".", CancellationToken.None);
        var names = await completions.GetAsync(test.Document("Name.cs"), test.Marker("Name.cs"), null, CancellationToken.None);

        Assert.Equal(".,;()[]", members.Items.Single(i => i.Label == "Find").CommitCharacters);
        Assert.NotEmpty(names.Items);
        Assert.All(names.Items, i => Assert.Null(i.CommitCharacters));
    }

    [Fact]
    public async Task Signature_help_picks_the_overload_the_typed_arguments_fit()
    {
        var test = TestCode.Create("""
            class C
            {
                void M() { var x = System.Math.Max(1.5, $$ }
            }
            """);

        var help = await SignatureHelp.AtAsync(test.Document("Test.cs"), test.Marker("Test.cs"), CancellationToken.None);

        Assert.NotNull(help);
        var active = help.Signatures[help.ActiveSignature];
        Assert.Contains("double val1", active.Label);
        Assert.Equal(1, help.ActiveParameter);
    }

    [Fact]
    public async Task Hover_shows_the_signature_and_the_summary()
    {
        var test = TestCode.Create("""
            class C
            {
                /// <summary>Adds <paramref name="a"/> to one.</summary>
                int AddOne(int a) => a + 1;
                int M() => $$AddOne(2);
            }
            """);
        var symbol = await test.SymbolAtMarkerAsync();

        var markdown = await Hover.MarkdownAsync(test.Document("Test.cs"), symbol, test.Marker("Test.cs"), CancellationToken.None);

        Assert.Contains("int C.AddOne(int a)", markdown);
        Assert.Contains("Adds `a` to one.", markdown);
    }

    [Fact]
    public async Task Classification_tells_types_parameters_locals_and_methods_apart()
    {
        var code = """
            class Order { }
            class C
            {
                int M(Order order) { var count = 1; return N(count); }
                int N(int x) => x;
            }
            """;
        var test = TestCode.Create(code);

        var result = await Classification.ForDocumentAsync(test.Document("Test.cs"), CancellationToken.None);
        string KindAt(string word) => Classification.Kinds[result.Kinds[result.Starts.ToList().IndexOf(code.IndexOf(word, StringComparison.Ordinal))]];

        Assert.Equal("type", KindAt("Order order"));
        Assert.Equal("parameter", KindAt("order)"));
        Assert.Equal("local", KindAt("count = 1"));
        Assert.Equal("method", KindAt("N(count)"));
    }

    [Fact]
    public async Task Triple_slash_above_a_method_becomes_its_documentation_comment()
    {
        var code = "class C\n{\n    ///\n    int M<T>(int a, string b) => 1;\n}\n";
        var test = TestCode.Create(code);
        var offset = code.IndexOf("///", StringComparison.Ordinal) + 3;

        var result = await new DocumentationComment().ExpandAsync(test.Document("Test.cs"), offset, CancellationToken.None);
        var edit = Assert.Single(result.Edits);

        Assert.Contains("/// <summary>", edit.NewText);
        Assert.Contains("<typeparam name=\"T\">", edit.NewText);
        Assert.Contains("<param name=\"a\">", edit.NewText);
        Assert.Contains("<param name=\"b\">", edit.NewText);
        Assert.Contains("<returns>", edit.NewText);
    }

    [Fact]
    public async Task Go_to_definition_on_an_interface_offers_its_implementations()
    {
        var test = TestCode.Create("""
            interface $$IShape { }
            class Circle : IShape { }
            class Square : IShape { }
            """);
        var symbol = await test.SymbolAtMarkerAsync();

        var targets = await SymbolNavigation.ImplementationsAsync(test.Solution, symbol, CancellationToken.None);

        Assert.Equal(["class Circle", "class Square"], targets.Select(t => t.Label));
    }

    [Fact]
    public void Line_diff_shows_changed_lines_with_context()
    {
        var lines = LineDiff.Of("a\nb\nc\nd\ne\nf\ng", "a\nb\nc\nX\ne\nf\ng");

        Assert.Equal([" c", "- d", "+ X", " e"], lines.Select(l => $"{l.Kind}{(l.Kind == " " ? "" : " ")}{l.Text}"));
    }

    [Fact]
    public async Task Formatting_follows_the_file_using_tabs()
    {
        var test = TestCode.Create("class C\n{\n\tint a;\n\tvoid M()\n\t{\n\t}\n}\n");
        var document = test.Document("Test.cs");
        var root = (await document.GetSyntaxRootAsync())!;
        var method = root.DescendantNodes().OfType<Microsoft.CodeAnalysis.CSharp.Syntax.MethodDeclarationSyntax>().Single();
        var withStatement = method.WithBody(method.Body!.AddStatements(Microsoft.CodeAnalysis.CSharp.SyntaxFactory.ParseStatement("a = 1;")))
            .WithAdditionalAnnotations(Microsoft.CodeAnalysis.Formatting.Formatter.Annotation);

        var formatted = await Formatting.FormatAnnotatedAsync(document.WithSyntaxRoot(root.ReplaceNode(method, withStatement)), CancellationToken.None);

        Assert.Contains("\n\t\ta = 1;\n", await TestCode.TextAsync(formatted));
    }
}

public class TemplateContextTests
{
    [Theory]
    [InlineData("class C { prop$$ }", "member", "C")]
    [InlineData("class C { void M() { foreach$$ } }", "statement", "C")]
    [InlineData("class C { int M() => cw$$; }", "none", "C")]
    [InlineData("cw$$", "statement", null)]
    public async Task The_cursor_is_among_members_or_statements(string code, string context, string? typeName)
    {
        var test = TestCode.Create(code);

        var result = await Ide.Server.Templates.TemplateContexts.AtAsync(test.Document("Test.cs"), test.Marker("Test.cs"), CancellationToken.None);

        Assert.Equal(context, result.Context);
        Assert.Equal(typeName, result.TypeName);
    }

    [Fact]
    public async Task Parameter_hints_skip_a_call_that_is_only_in_the_generated_code()
    {
        var test = TestCode.Create("class C { void Add(int x) { } void M(int y) { Add(y$$); } }");

        var own = await SignatureHelp.AtAsync(test.Document("Test.cs"), test.Marker("Test.cs"), CancellationToken.None);
        var generated = await SignatureHelp.AtAsync(test.Document("Test.cs"), test.Marker("Test.cs"), _ => false, CancellationToken.None);

        Assert.NotNull(own);
        Assert.Null(generated);
    }
}
