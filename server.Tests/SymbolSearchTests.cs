using Ide.Server.Search;

namespace Ide.Server.Tests;

public sealed class SymbolSearchTests : IDisposable
{
    readonly string root = Directory.CreateTempSubdirectory("ide-search-").FullName;

    public void Dispose() => Directory.Delete(root, recursive: true);

    [Fact]
    public async Task Files_that_are_not_C_sharp_are_found_too()
    {
        Directory.CreateDirectory(Path.Combine(root, "wwwroot"));
        Directory.CreateDirectory(Path.Combine(root, "obj"));
        File.WriteAllText(Path.Combine(root, "Orders.razor"), "");
        File.WriteAllText(Path.Combine(root, "wwwroot", "orders.css"), "");
        File.WriteAllText(Path.Combine(root, "obj", "orders.json"), "");
        var solution = TestCode.Create("class OrderService { }").Solution;
        solution = solution.WithProjectFilePath(solution.ProjectIds[0], Path.Combine(root, "Test.csproj"));

        var results = await SymbolSearch.RunAsync(solution, "order", CancellationToken.None);

        Assert.Equal([("class", "OrderService"), ("file", "orders.css"), ("file", "Orders.razor")], results.Select(r => (r.Kind, r.Name)));
    }
}
