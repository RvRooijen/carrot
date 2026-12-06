using System.Text.Json;
using Ide.Server.Probes;
using Ide.Server.Views;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace Ide.Server.Rpc.Endpoints;

public record ViewTypeRequest(string Type);
public record SaveViewManifestRequest(string Type, IReadOnlyList<ViewTrace> Traces, IReadOnlyList<string> Within);
public record RevealRequest(string Type, string? Member, string? Find);
public record RevealResult(string? Path, int Offset);
public record PrepareRunRequest(string ProjectPath);
public record FileClassesRequest(string Path);
// Offset is the class name in the file, where Create view puts the cursor.
public record FileClass(string Type, string Name, int Offset, bool HasView);

// The views on the canvas, and getting a run ready for them.
public sealed class ViewEndpoints(WorkspaceState workspace, SymbolLocator locator, ViewStore store, ViewMaker maker, RunPreparer preparer) : IRpcEndpoint
{
    public Task<IReadOnlyList<ViewInfo>> GetViews(object? request = null) => store.ListAsync(CancellationToken.None);

    public bool HasViews(object? request = null) => store.Any();

    // The classes declared in a file, for Open view and Create view in the explorer.
    public async Task<IReadOnlyList<FileClass>> GetFileClasses(FileClassesRequest request)
    {
        if (workspace.TryGetDocument(request.Path) is not { } document
            || await document.GetSyntaxRootAsync() is not { } root
            || await document.GetSemanticModelAsync() is not { } model)
            return [];

        return root.DescendantNodes()
            .OfType<ClassDeclarationSyntax>()
            .Select(declaration => (declaration, symbol: model.GetDeclaredSymbol(declaration)))
            .Where(c => c.symbol != null)
            .Select(c =>
            {
                var type = Symbols.Metadata(c.symbol!);
                return new FileClass(type, c.symbol!.Name, c.declaration.Identifier.SpanStart, store.Exists(type));
            })
            .ToList();
    }

    // The class Create view would make a view of, so its tab can open while Claude works.
    public async Task<FileClass?> GetViewTarget(PositionRequest request)
    {
        if (await locator.SymbolAtAsync(request.Path, request.Offset) is not var (_, symbol, _) || ClassOf(symbol) is not { } type)
            return null;
        var name = Symbols.Metadata(type);
        return new FileClass(name, type.Name, request.Offset, store.Exists(name));
    }

    // Create view on the class under the cursor (or the class the cursor is in).
    public async Task<ViewResult> CreateView(PositionRequest request)
    {
        if (await locator.SymbolAtAsync(request.Path, request.Offset) is not var (_, symbol, _))
            return new ViewResult(false, "No class at the cursor", null);
        if (ClassOf(symbol) is not { } type)
            return new ViewResult(false, "Views are made of classes", null);
        try
        {
            return await maker.CreateAsync(type);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return new ViewResult(false, e.Message, null);
        }
    }

    public async Task<ViewResult> UpdateView(ViewTypeRequest request)
    {
        try
        {
            return await maker.UpdateAsync(request.Type);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return new ViewResult(false, e.Message, null);
        }
    }

    public void CancelView(object? request = null) => maker.Cancel();

    public void DeleteView(ViewTypeRequest request) => store.Delete(request.Type);

    // What a view asked for when it loaded; the next run traces that.
    public async Task<ViewInfo> SaveViewManifest(SaveViewManifestRequest request)
    {
        await store.WriteManifestAsync(new ViewManifest(request.Type, request.Traces, request.Within), CancellationToken.None);
        return await store.DescribeAsync(request.Type, CancellationToken.None);
    }

    public async Task<RevealResult> Reveal(RevealRequest request)
    {
        if (workspace.Solution is not { } solution)
            return new RevealResult(null, 0);
        var found = await Symbols.LocateAsync(solution, request.Type, request.Member, request.Find, CancellationToken.None);
        return found is var (path, offset) ? new RevealResult(path, offset) : new RevealResult(null, 0);
    }

    public async Task<RunPreparation> PrepareRun(PrepareRunRequest request)
    {
        try
        {
            return await preparer.PrepareAsync(request.ProjectPath, CancellationToken.None);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return new RunPreparation(false, $"Views not attached: {e.Message}", null, null, null, [], []);
        }
    }

    public static INamedTypeSymbol? ClassOf(ISymbol symbol) => symbol switch
    {
        INamedTypeSymbol { TypeKind: TypeKind.Class } type => type,
        INamedTypeSymbol => null,
        _ => symbol.ContainingType is { TypeKind: TypeKind.Class } containing ? containing : null,
    };
}
