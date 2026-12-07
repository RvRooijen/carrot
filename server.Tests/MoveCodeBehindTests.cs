using Ide.Server.Refactoring;
using Microsoft.CodeAnalysis.CSharp;

namespace Ide.Server.Tests;

public class MoveCodeBehindTests
{
    // What the Razor generator makes of the file, as far as it matters here.
    const string Generated = """
        namespace Shop.Pages
        {
            using global::System;
            using global::Microsoft.AspNetCore.Components
        #nullable disable
            ;
            public partial class List<TItem> : global::Microsoft.AspNetCore.Components.ComponentBase { }
        }
        """;

    static string? CodeBehind(string razor) =>
        MoveCodeBehind.CodeBehind(razor, MoveCodeBehind.BlockAt(razor, razor.IndexOf("@code"))!, CSharpSyntaxTree.ParseText(Generated).GetRoot(), fileScoped: true);

    [Fact]
    public void The_block_becomes_a_partial_class()
    {
        var razor = "<p>@count</p>\n\n@code {\n    int count;\n    string brace = \"}\";\n}\n";

        Assert.Equal(
            "using System;\nusing Microsoft.AspNetCore.Components;\n\nnamespace Shop.Pages;\n\npublic partial class List<TItem>\n{\n    int count;\n    string brace = \"}\";\n}\n",
            CodeBehind(razor));
    }

    [Fact]
    public void A_block_with_markup_in_it_does_not_move() =>
        Assert.Null(CodeBehind("@code {\n    RenderFragment Title => @<h1>Title</h1>;\n}\n"));

    [Theory]
    [InlineData("<p></p>\n\n@code {\n    int x;\n}\n", "<p></p>\n")]
    [InlineData("<p></p>\n@code { int x; }\n\n\n<b></b>\n", "<p></p>\n\n<b></b>\n")]
    [InlineData("@code {\n}\n<p></p>\n", "<p></p>\n")]
    public void The_rest_of_the_file_stays(string razor, string expected)
    {
        var edit = MoveCodeBehind.Removal(razor, MoveCodeBehind.BlockAt(razor, razor.IndexOf("@code"))!);

        Assert.Equal(expected, razor.Remove(edit.Start, edit.Length).Insert(edit.Start, edit.NewText));
    }

    [Fact]
    public void Only_on_the_directive_itself()
    {
        var razor = "<p></p>\n@code\n{\n    int x;\n}\n";

        Assert.NotNull(MoveCodeBehind.BlockAt(razor, razor.IndexOf("code")));
        Assert.Null(MoveCodeBehind.BlockAt(razor, razor.IndexOf("int x")));
        Assert.Null(MoveCodeBehind.BlockAt(razor, 2));
    }
}
