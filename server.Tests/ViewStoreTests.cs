using Ide.Server.Rpc;
using Ide.Server.Views;
using Ide.Server.Workspace;
using System.Text.Json;

namespace Ide.Server.Tests;

public class ViewStoreTests
{
    const string Code = """
        namespace Shop
        {
            public class Orders
            {
                public int Place(string sku) => Check(sku) ? 1 : 0;
                bool Check(string sku) => sku.Length > 0;
                public class Line { public void Add() { } }
            }
            public class Stock { public int Place() => 0; }
        }
        """;

    static (ViewStore Store, string Folder) Store()
    {
        var folder = Directory.CreateTempSubdirectory("ide-views").FullName;
        var test = TestCode.Create(("Orders.cs", Code));
        var workspace = new WorkspaceState(new ClientNotifications());
        workspace.Use(test.Solution, Path.Combine(folder, "Shop.slnx"));
        return (new ViewStore(workspace), folder);
    }

    static ViewTrace Trace(string type, string member) => new(type, member, JsonDocument.Parse("{\"args\":[\"sku\"]}").RootElement);

    [Fact]
    public async Task A_view_is_kept_in_ide_views_and_what_it_asked_for_is_checked_against_the_code()
    {
        var (store, folder) = Store();
        await store.WriteHtmlAsync("Shop.Orders", "<script>ide.ready()</script>", CancellationToken.None);
        await store.WriteManifestAsync(new ViewManifest("Shop.Orders", [Trace("Shop.Orders", "Place"), Trace("Shop.Orders", "Gone")], ["Shop.Orders.Check", "Shop.Nope"]), CancellationToken.None);

        var view = Assert.Single(await store.ListAsync(CancellationToken.None));

        Assert.True(File.Exists(Path.Combine(folder, ".ide", "views", "Shop.Orders.html")));
        Assert.Equal("Orders", view.Name);
        Assert.Equal("Test", view.Project);
        Assert.True(view.Recorded);
        Assert.Equal(["Shop.Orders.Gone", "Shop.Nope"], view.Missing);
    }

    [Fact]
    public async Task A_nested_type_is_found_with_dots_or_a_plus()
    {
        var (store, _) = Store();
        await store.WriteHtmlAsync("Shop.Orders+Line", "<script>ide.ready()</script>", CancellationToken.None);
        await store.WriteManifestAsync(new ViewManifest("Shop.Orders+Line", [Trace("Shop.Orders.Line", "Add")], []), CancellationToken.None);

        var view = Assert.Single(await store.ListAsync(CancellationToken.None));

        Assert.Empty(view.Missing);
        Assert.Equal("Line", view.Name);
    }

    [Fact]
    public async Task Writing_the_view_again_forgets_what_it_asked_for_until_it_loads()
    {
        var (store, _) = Store();
        await store.WriteHtmlAsync("Shop.Orders", "<script>ide.ready()</script>", CancellationToken.None);
        await store.WriteManifestAsync(new ViewManifest("Shop.Orders", [Trace("Shop.Orders", "Place")], []), CancellationToken.None);

        await store.WriteHtmlAsync("Shop.Orders", "<script>/* updated */ ide.ready()</script>", CancellationToken.None);

        Assert.False((await store.DescribeAsync("Shop.Orders", CancellationToken.None)).Recorded);
    }

    [Fact]
    public async Task Renaming_a_type_renames_its_view_and_the_names_in_every_view()
    {
        var (store, folder) = Store();
        await store.WriteHtmlAsync("Shop.Orders", """<script>ide.trace({ type: "Shop.Orders", member: "Place" }, {}, e => {}); ide.logs({ within: 'Shop.Orders.Check' }, e => {}); ide.ready()</script>""", CancellationToken.None);
        await store.WriteManifestAsync(new ViewManifest("Shop.Orders", [Trace("Shop.Orders", "Place")], ["Shop.Orders.Check"]), CancellationToken.None);

        store.Renamed("Shop.Orders", null, "Purchases");

        var views = Path.Combine(folder, ".ide", "views");
        Assert.False(File.Exists(Path.Combine(views, "Shop.Orders.html")));
        var html = File.ReadAllText(Path.Combine(views, "Shop.Purchases.html"));
        Assert.Contains("type: \"Shop.Purchases\"", html);
        Assert.Contains("'Shop.Purchases.Check'", html);
        var manifest = store.ReadManifest("Shop.Purchases")!;
        Assert.Equal("Shop.Purchases", manifest.Type);
        Assert.Equal("Shop.Purchases", manifest.Traces[0].Type);
        Assert.Equal(["Shop.Purchases.Check"], manifest.Within);
    }

    [Fact]
    public async Task Renaming_a_traced_method_renames_it_in_the_view_unless_another_traced_type_has_one_by_that_name()
    {
        var (store, _) = Store();
        await store.WriteHtmlAsync("Shop.Orders", """<script>ide.trace({ type: 'Shop.Orders', member: 'Place' }, {}, e => {}); ide.ready()</script>""", CancellationToken.None);
        await store.WriteManifestAsync(new ViewManifest("Shop.Orders", [Trace("Shop.Orders", "Place")], []), CancellationToken.None);
        await store.WriteHtmlAsync("Shop.Stock", """<script>ide.trace({ type: 'Shop.Orders', member: 'Place' }, {}, e => {}); ide.trace({ type: 'Shop.Stock', member: 'Place' }, {}, e => {}); ide.ready()</script>""", CancellationToken.None);
        await store.WriteManifestAsync(new ViewManifest("Shop.Stock", [Trace("Shop.Orders", "Place"), Trace("Shop.Stock", "Place")], []), CancellationToken.None);

        store.Renamed("Shop.Orders", "Place", "Submit");

        Assert.Contains("member: 'Submit'", File.ReadAllText(store.HtmlPath("Shop.Orders")));
        Assert.Equal("Submit", store.ReadManifest("Shop.Orders")!.Traces[0].Member);
        // Which `Place` the view meant is not clear from the text: the manifest knows, the html is left.
        Assert.DoesNotContain("Submit", File.ReadAllText(store.HtmlPath("Shop.Stock")));
        Assert.Equal("Submit", store.ReadManifest("Shop.Stock")!.Traces[0].Member);
    }

    [Fact]
    public void A_reply_without_a_working_view_is_no_view()
    {
        Assert.Null(ViewMaker.Html("Sure! Here is an idea."));
        Assert.Null(ViewMaker.Html("```html\n<p>no api</p>\n```"));
        Assert.Contains("ide.ready()", ViewMaker.Html("snippet:\n```html\n<b>x</b>\n```\nfile:\n```html\n<html><script>ide.ready()</script></html>\n```")!);
    }
}
