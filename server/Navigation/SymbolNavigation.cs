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
