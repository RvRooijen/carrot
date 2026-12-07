using Ide.Server.Rpc;
using Ide.Server.Styles;
using Ide.Server.Workspace;

namespace Ide.Server.Tests;

public sealed class CssNavigationTests : IDisposable
{
    readonly string root = Directory.CreateTempSubdirectory("ide-css-").FullName;

    public void Dispose() => Directory.Delete(root, recursive: true);

    const string Css = """
        /* .bar { } */
        .bar, .other { color: red; }
        .bar:hover { color: blue; }
        .bar__link { color: green; }
        @media (min-width: 600px) {
            .bar { margin: .5em; }
        }
        """;

    [Theory]
    [InlineData("""<div class="$$bar"></div>""", "bar")]
    [InlineData("""<div @onclick="() => A()" class="x bar$$ y"></div>""", "bar")]
    [InlineData("""<div class="x @(open ? "ba$$r" : "")"></div>""", "bar")]
    [InlineData("""<NavLink ActiveClass="b$$ar">""", "bar")]
    [InlineData("""<div class="x" id="b$$ar"></div>""", null)]
    [InlineData("""<div class="@b$$ar"></div>""", null)]
    [InlineData("""<div class="x">b$$ar</div>""", null)]
    public void A_class_is_found_in_a_class_attribute(string markup, string? expected)
    {
        var offset = markup.IndexOf("$$");

        Assert.Equal(expected, CssNavigation.ClassAt("Page.razor", markup.Replace("$$", ""), offset));
    }

    [Fact]
    public async Task From_markup_to_the_rules_of_the_class_itself()
    {
        Write("site.css", Css);
        var page = Write("Page.razor", """<p class="bar"></p>""");

        var targets = await CssNavigation.TargetsAsync(Workspace(), page, 12, CancellationToken.None);

        Assert.Equal([(".bar, .other", "site.css:2"), (".bar", "site.css:6")], targets.Select(t => (t.Label, t.Detail)));
        Assert.StartsWith("bar, .other", Css[targets[0].Offset..]);
    }

    [Fact]
    public async Task From_a_stylesheet_to_where_the_class_is_used()
    {
        var css = Write("site.css", Css);
        Write("Page.razor", """
            <p class="bar__link">bar</p>
            <p class="x bar"></p>
            """);

        var target = Assert.Single(await CssNavigation.TargetsAsync(Workspace(), css, Css.IndexOf(".bar, .other") + 2, CancellationToken.None));
        var usages = await CssNavigation.UsagesAsync(Workspace(), css, Css.IndexOf(".bar, .other"), CancellationToken.None);

        Assert.Equal("Page.razor:2", target.Detail);
        Assert.Equal([2, 3, 6, 2], usages!.Usages.Select(u => u.Line));
        Assert.Equal([true, true, true, false], usages.Usages.Select(u => u.IsDefinition));
    }

    string Write(string name, string text)
    {
        var path = Path.Combine(root, name);
        File.WriteAllText(path, text);
        return path;
    }

    WorkspaceState Workspace()
    {
        var project = Path.Combine(root, "Test.csproj");
        var solution = TestCode.Create("class C { }").Solution;
        var workspace = new WorkspaceState(new ClientNotifications());
        workspace.Use(solution.WithProjectFilePath(solution.ProjectIds[0], project), project);
        return workspace;
    }
}
