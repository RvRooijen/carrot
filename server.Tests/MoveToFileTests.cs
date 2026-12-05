using Ide.Server.Refactoring;
using Ide.Server.Rpc;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;

namespace Ide.Server.Tests;

public class MoveToFileTests
{
    [Fact]
    public async Task A_type_goes_to_its_own_file_with_the_usings_it_needs()
    {
        var test = TestCode.Create("""
            using System.Text;
            using System.Collections.Generic;

            namespace Shop;

            public interface $$IExtractor
            {
                List<string> Extract(string path);
            }

            public class Orders
            {
                StringBuilder text = new();
            }
            """);
        var move = new MoveToFile(new Proposals(new WorkspaceState(new ClientNotifications())));

        var proposal = await move.ProposeAsync(test.Document("Test.cs"), await test.SymbolAtMarkerAsync(), CancellationToken.None);

        Assert.True(proposal.Success, proposal.Message);
        var file = Assert.Single(proposal.NewFiles);
        Assert.EndsWith("IExtractor.cs", file.Path);
        Assert.Contains("using System.Collections.Generic;", file.Text);
        Assert.DoesNotContain("System.Text", file.Text);
        Assert.Contains("namespace Shop;", file.Text);
        Assert.DoesNotContain("Orders", file.Text);
        var change = Assert.Single(proposal.Changes);
        Assert.Contains(change.Lines, l => l.Kind == "-" && l.Text.Contains("interface IExtractor"));
    }

    [Fact]
    public async Task A_type_only_named_in_base_lists_counts_as_unused()
    {
        var test = TestCode.Create("""
            public interface $$IExtractor { string Extract(string path); }
            public class PdfExtractor : IExtractor { public string Extract(string path) => ""; }
            """);
        var type = (INamedTypeSymbol)await test.SymbolAtMarkerAsync();

        Assert.True(await Integration.IsUnusedAsync(test.Solution, type, CancellationToken.None));

        var used = TestCode.Create("""
            public interface $$IExtractor { string Extract(string path); }
            public class Indexer(IExtractor extractor) { }
            """);
        Assert.False(await Integration.IsUnusedAsync(used.Solution, (INamedTypeSymbol)await used.SymbolAtMarkerAsync(), CancellationToken.None));
    }
}

public class IntegrationReplyTests
{
    [Fact]
    public async Task Search_replace_sections_and_new_files_become_the_solution_after()
    {
        var test = TestCode.Create(("Extractor.cs", "public static class Extractor\n{\n\tpublic static string Text(string path) => path;\n}\n"));
        var folder = Path.GetDirectoryName(test.Document("Extractor.cs").FilePath)!;
        var reply = """
            Summary: Extractor is an instance now.

            ### Extractor.cs
            ```csharp
            <<<<<<< SEARCH
            public static class Extractor
            =======
            public sealed class Extractor
            >>>>>>> REPLACE
            <<<<<<< SEARCH
                public static string Text(string path) => path;
            =======
                public string Text(string path) => path.Trim();
            >>>>>>> REPLACE
            ```

            ### Reader.cs (new)
            ```csharp
            public sealed class Reader(Extractor extractor) { }
            ```
            """;

        var (after, problems) = await Integration.ApplyReplyAsync(test.Solution, folder, test.Document("Extractor.cs"), reply, CancellationToken.None);

        Assert.Empty(problems);
        var text = await TestCode.TextAsync(after.GetDocument(test.Documents["Extractor.cs"])!);
        Assert.Contains("public sealed class Extractor", text);
        Assert.Contains("\tpublic string Text(string path) => path.Trim();", text);
        Assert.Contains(after.Projects.Single().Documents, d => d.Name == "Reader.cs");
    }
}

public class ProposalRebaseTests
{
    static Solution With(Solution solution, DocumentId id, string text) =>
        solution.WithDocumentText(id, Microsoft.CodeAnalysis.Text.SourceText.From(text));

    [Fact]
    public async Task A_proposal_goes_on_top_of_edits_made_elsewhere_in_the_file_meanwhile()
    {
        var test = TestCode.Create("class A\n{\n    int X() => 1;\n\n    int Y() => 2;\n}\n");
        var id = test.Documents["Test.cs"];
        var before = test.Solution;
        var after = With(before, id, "class A\n{\n    int X() => 10;\n\n    int Y() => 2;\n}\n");
        var current = With(before, id, "class A\n{\n    int X() => 1;\n\n    int Y() => 20;\n}\n");

        var rebased = await Proposals.RebaseAsync(before, after, current);

        Assert.Equal("class A\n{\n    int X() => 10;\n\n    int Y() => 20;\n}\n", (await rebased!.GetDocument(id)!.GetTextAsync()).ToString());
    }

    [Fact]
    public async Task A_proposal_that_changes_the_same_line_does_not_fit()
    {
        var test = TestCode.Create("class A\n{\n    int X() => 1;\n}\n");
        var id = test.Documents["Test.cs"];
        var before = test.Solution;

        var rebased = await Proposals.RebaseAsync(before, With(before, id, "class A\n{\n    int X() => 10;\n}\n"), With(before, id, "class A\n{\n    int X() => 2;\n}\n"));

        Assert.Null(rebased);
    }
}
