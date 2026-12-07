using Ide.Server.Rpc;
using Ide.Server.Styles;
using Ide.Server.Workspace;

namespace Ide.Server.Tests;

public sealed class StylesheetsTests : IDisposable
{
    readonly string root = Directory.CreateTempSubdirectory("ide-styles-").FullName;

    public void Dispose() => Directory.Delete(root, recursive: true);

    [Theory]
    [InlineData("""<link rel="stylesheet" href="~/css/site.css" />""")]
    [InlineData("""<link rel="stylesheet" href="@Assets["css/site.css"]" />""")]
    public async Task Only_linked_stylesheets_apply(string link)
    {
        Write("App.razor", link);
        Write("wwwroot/css/site.css", ".site { }");
        Write("wwwroot/css/unused.css", ".unused { }");

        Assert.Equal(["site.css"], await NamesForAsync(Write("Page.razor", "<p></p>")));
    }

    [Fact]
    public async Task Links_of_the_file_itself_go_first()
    {
        Write("App.razor", """<link href="site.css">""");
        Write("wwwroot/site.css", "");
        Write("wwwroot/own.css", "");

        Assert.Equal(["own.css"], await NamesForAsync(Write("wwwroot/index.html", """<link href="own.css">""")));
    }

    [Fact]
    public async Task Without_links_every_stylesheet_applies_once()
    {
        Write("wwwroot/site.css", "");
        Write("wwwroot/site.min.css", "");

        Assert.Equal(["site.css"], await NamesForAsync(Write("Page.razor", "")));
    }

    [Fact]
    public async Task An_isolated_stylesheet_is_only_for_its_own_file()
    {
        Write("Page.razor.css", "");
        Write("Other.razor.css", "");

        Assert.Equal(["Page.razor.css"], await NamesForAsync(Write("Page.razor", "")));
    }

    [Fact]
    public async Task Elements_with_classes_are_listed_most_used_first()
    {
        Write("Page.razor", """
            <header id="top" class="bar"><p>Text</p></header>
            <div class="card  wide"></div>
            <div @onclick="() => Open()" class="card wide"></div>
            <span class="@color"></span>
            <NavLink class="link"></NavLink>
            """);

        var elements = await MarkupElements.ForAsync(Workspace(), Path.Combine(root, "Page.razor"), CancellationToken.None);

        Assert.Equal([("div", "card wide", 2), ("header", "bar", 1)], elements.Select(e => (e.Tag, e.Classes, e.Count)));
        Assert.Equal(0, elements[1].Offset);
    }

    [Theory]
    [InlineData("wwwroot/css/site.css", "../img/logo.png", true)]
    [InlineData("Page.razor", "img/logo.png", true)]
    [InlineData("Page.razor", "~/img/logo.png?v=1", true)]
    [InlineData("Page.razor", "/img/other.png", false)]
    [InlineData("Page.razor", "../../secret.png", false)]
    [InlineData("Page.razor", "appsettings.json", false)]
    public async Task An_image_is_found_beside_the_file_or_in_wwwroot(string from, string url, bool found)
    {
        Write("wwwroot/img/logo.png", "png");
        Write("appsettings.json", "{}");

        var data = await Assets.DataUrlAsync(Workspace(), Write(from, ""), url);

        Assert.Equal(found ? "data:image/png;base64,cG5n" : null, data);
    }

    [Fact]
    public async Task Components_come_with_their_own_stylesheet()
    {
        Write("_Imports.razor", "@using System");
        Write("NavRail.razor", "<nav></nav>");
        Write("NavRail.razor.css", "nav { }");

        var components = await RazorComponents.ForAsync(Workspace(), Write("Page.razor", "<NavRail />"));

        Assert.Equal([("NavRail", "nav { }"), ("Page", null)], components.Select(c => (c.Name, c.Styles)).Order());
    }

    string Write(string name, string text)
    {
        var path = Path.Combine(root, name.Replace('/', Path.DirectorySeparatorChar));
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, text);
        return path;
    }

    async Task<IEnumerable<string>> NamesForAsync(string path) =>
        (await Stylesheets.ForAsync(Workspace(), path)).Select(s => Path.GetFileName(s.Path));

    WorkspaceState Workspace()
    {
        var project = Path.Combine(root, "Test.csproj");
        var solution = TestCode.Create("class C { }").Solution;
        var workspace = new WorkspaceState(new ClientNotifications());
        workspace.Use(solution.WithProjectFilePath(solution.ProjectIds[0], project), project);
        return workspace;
    }
}
