using Ide.Server.Rpc;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.FindSymbols;

namespace Ide.Server.Navigation;

// Go to definition (F12, Ctrl+click) and find usages (Shift+F12).
public static class SymbolNavigation
{
    const int MaxUsages = 1000;

    public static DefinitionResult Definition(ISymbol symbol)
    {
        var location = SourceLocations(symbol).FirstOrDefault();
        return location == null
            ? new DefinitionResult(null, 0, $"{symbol.ToDisplayString()} has no source in this solution")
            : new DefinitionResult(location.SourceTree!.FilePath, location.SourceSpan.Start, null);
    }

    static readonly SymbolDisplayFormat LabelFormat = SymbolDisplayFormat.MinimallyQualifiedFormat
        .WithKindOptions(SymbolDisplayKindOptions.IncludeTypeKeyword)
        .WithMemberOptions(SymbolDisplayMemberOptions.IncludeContainingType | SymbolDisplayMemberOptions.IncludeParameters)
        .WithParameterOptions(SymbolDisplayParameterOptions.IncludeType);

    // What implements an interface or interface member, derives from an abstract class, or overrides an abstract or
    // virtual member: empty for anything else.
    public static async Task<IReadOnlyList<DefinitionTarget>> ImplementationsAsync(Solution solution, ISymbol symbol, CancellationToken cancellationToken)
    {
        symbol = symbol.OriginalDefinition;
        IEnumerable<ISymbol> found = symbol switch
        {
            INamedTypeSymbol { TypeKind: TypeKind.Interface } type => await SymbolFinder.FindImplementationsAsync(type, solution, cancellationToken: cancellationToken),
            INamedTypeSymbol { IsAbstract: true, TypeKind: TypeKind.Class } type => await SymbolFinder.FindDerivedClassesAsync(type, solution, cancellationToken: cancellationToken),
            IMethodSymbol or IPropertySymbol or IEventSymbol when symbol.ContainingType?.TypeKind == TypeKind.Interface
                => await SymbolFinder.FindImplementationsAsync(symbol, solution, cancellationToken: cancellationToken),
            IMethodSymbol or IPropertySymbol or IEventSymbol when symbol.IsAbstract || symbol.IsVirtual
                => await SymbolFinder.FindOverridesAsync(symbol, solution, cancellationToken: cancellationToken),
            _ => [],
        };

        return found
            .SelectMany(s => SourceLocations(s).Take(1).Select(l => Target(s, l.SourceTree!.FilePath, l.SourceSpan.Start, null)))
            .OrderBy(t => t.Label)
            .ToList();
    }

    public static DefinitionTarget Target(ISymbol symbol, string path, int offset, string? note)
    {
        var file = Path.GetFileName(path);
        return new DefinitionTarget(symbol.ToDisplayString(LabelFormat), note == null ? file : $"{note}, {file}", path, offset, 0, 0, false);
    }

    public static async Task<UsagesResult> UsagesAsync(Solution solution, ISymbol symbol, CancellationToken cancellationToken)
    {
        var found = new List<(Location Location, bool IsDefinition)>();
        var references = await SymbolFinder.FindReferencesAsync(symbol, solution, cancellationToken);

        foreach (var reference in references)
        {
            found.AddRange(SourceLocations(reference.Definition).Select(l => (l, true)));
            found.AddRange(reference.Locations.Where(l => !l.IsImplicit).Select(l => (l.Location, false)));
        }

        var usages = new List<Usage>();
        foreach (var (location, isDefinition) in found
            .Where(f => f.Location.IsInSource && !ProjectFiles.IsBuildOutput(f.Location.SourceTree!.FilePath))
            .DistinctBy(f => (f.Location.SourceTree!.FilePath, f.Location.SourceSpan.Start))
            .Take(MaxUsages))
        {
            var text = await location.SourceTree!.GetTextAsync(cancellationToken);
            var line = text.Lines.GetLineFromPosition(location.SourceSpan.Start);
            usages.Add(new Usage(
                location.SourceTree.FilePath,
                location.SourceSpan.Start,
                line.LineNumber + 1,
                location.SourceSpan.Start - line.Start,
                location.SourceSpan.Length,
                line.ToString(),
                isDefinition));
        }

        var ordered = usages
            .OrderBy(u => u.Path, StringComparer.OrdinalIgnoreCase)
            .ThenBy(u => u.Offset)
            .ToList();
        return new UsagesResult(symbol.Name, ordered, null);
    }

    static IEnumerable<Location> SourceLocations(ISymbol symbol) =>
        symbol.OriginalDefinition.Locations.Where(l => l.IsInSource && !ProjectFiles.IsBuildOutput(l.SourceTree!.FilePath));
}
