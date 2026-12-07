using Ide.Server.Completion;
using Ide.Server.Rpc;

namespace Ide.Server.Tests;

public class RazorEditsTests
{
    [Theory]
    [InlineData("@page \"/\"\n\n<p></p>\n", "@page \"/\"\n@using System.Text\n\n<p></p>\n")]
    [InlineData("@page \"/\"\n@using System.IO\n@inject A B\n", "@page \"/\"\n@using System.IO\n@using System.Text\n@inject A B\n")]
    [InlineData("<p></p>\n", "@using System.Text\n<p></p>\n")]
    [InlineData("@using System.IO", "@using System.IO\n@using System.Text\n")]
    public void A_using_goes_with_the_other_directives(string razor, string expected)
    {
        var edit = Assert.Single(RazorEdits.Usings([new TextEdit(100, 0, "    using global::System.Text;\r\n")], razor));

        Assert.Equal(expected, razor.Insert(edit.Start, edit.NewText));
    }

    [Fact]
    public void Other_edits_to_the_generated_code_are_left_out() =>
        Assert.Empty(RazorEdits.Usings([new TextEdit(100, 4, "\r\n")], "<p></p>"));

    [Theory]
    [InlineData("protected override ", false)]
    [InlineData("override ", true)]
    public void An_override_is_indented_as_in_the_razor_file(string typed, bool addsModifier)
    {
        var member = "\n\n        protected override Task OnInitializedAsync()\n        {\n            return base.OnInitializedAsync();\n        }";

        var result = RazorEdits.Override($"\n\n    {typed}", member, wordStart: 100);

        Assert.Equal("Task OnInitializedAsync()\n    {\n        return base.OnInitializedAsync();\n    }", result!.Value.InsertText);
        Assert.Equal(addsModifier ? new TextEdit(91, 9, "protected override ") : null, result.Value.Modifiers);
    }
}
