using System.Text;
using Ide.Server.Navigation;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Tests;

public class RazorSourceTests
{
    [Fact]
    public async Task A_usage_in_generated_code_is_shown_in_the_razor_file()
    {
        var path = Path.Combine(Path.GetTempPath(), "ide-tests", "Page.razor");
        var test = TestCode.Create(
            ("Page.razor.cs", "public partial class Page { string $$Title { get; } = \"\"; }"),
            // As the Razor generator writes it, with the text between the markers from line 2 of the .razor file.
            ("Page_razor.g.cs", $$"""
                #pragma checksum "{{path}}" "{ff1816ec-aa5e-4d10-87f7-6f4963833460}" "00"
                public partial class Page
                {
                    void Render(string text)
                    {
                        Render(
                #line (2,5)-(2,10) "{{path}}"
                Title

                #line default
                #line hidden
                        );
                    }
                }
                """));
        var project = test.Solution.Projects.Single();
        var solution = test.Solution.AddAdditionalDocument(DocumentId.CreateNewId(project.Id), "Page.razor", SourceText.From("<h1>\n   @Title\n</h1>\n", Encoding.UTF8), filePath: path);

        var result = await SymbolNavigation.UsagesAsync(solution, await test.SymbolAtMarkerAsync("Page.razor.cs"), CancellationToken.None);

        Assert.Equal(
            [("Page.razor", 2, 4, false), ("Page.razor.cs", 1, 35, true)],
            result.Usages.Select(u => (Path.GetFileName(u.Path), u.Line, u.Column, u.IsDefinition)));
    }
}
