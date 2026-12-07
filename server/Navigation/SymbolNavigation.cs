using Ide.Server.Rpc;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.FindSymbols;

namespace Ide.Server.Navigation;

// Go to definition (F12, Ctrl+click) and find usages (Shift+F12), in C# and in the C# of Razor files.
public static class SymbolNavigation
{
    const int MaxUsages = 1000;

    public static async Task<DefinitionResult> DefinitionAsync(Solution solution, ISymbol symbol, CancellationToken cancellationToken)
    {
        // A component with code-behind is declared in both files; the .razor file is the one to go to.
        var places = await PlacesAsync(solution, symbol, cancellationToken);
        var place = places.FirstOrDefault(p => symbol is INamedTypeSymbol && RazorSource.IsRazor(p.Path)) ?? places.FirstOrDefault();
        return place == null
            ? new DefinitionResult(null, 0, $"{symbol.ToDisplayString()} has no source in this solution")
            : new DefinitionResult(place.Path, place.Offset, null);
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

        var targets = new List<DefinitionTarget>();
        foreach (var implementation in found)
        {
            if ((await PlacesAsync(solution, implementation, cancellationToken)).FirstOrDefault() is { } place)
                targets.Add(Target(implementation, place.Path, place.Offset, null));
        }
        return targets.OrderBy(t => t.Label).ToList();
    }

    public static DefinitionTarget Target(ISymbol symbol, string path, int offset, string? note)
    {
        var file = Path.GetFileName(path);
        return new DefinitionTarget(symbol.ToDisplayString(LabelFormat), note == null ? file : $"{note}, {file}", path, offset, 0, 0, false);
    }

    public static async Task<UsagesResult> UsagesAsync(Solution solution, ISymbol symbol, CancellationToken cancellationToken)
    {
        var found = new List<(RazorSource.Place Place, bool IsDefinition)>();
        var references = await SymbolFinder.FindReferencesAsync(symbol, solution, cancellationToken);

        foreach (var reference in references)
        {
            // The get and set of a property come along as definitions of their own.
            if (reference.Definition is not IMethodSymbol { AssociatedSymbol: not null })
                found.AddRange((await PlacesAsync(solution, reference.Definition, cancellationToken)).Select(p => (p, true)));
            foreach (var location in reference.Locations.Where(l => !l.IsImplicit))
            {
                if (await RazorSource.PlaceAsync(solution, location.Location, cancellationToken) is { } place)
                    found.Add((place, false));
                else if (reference.Definition is INamedTypeSymbol type)
                    found.AddRange((await RazorSource.TagsAsync(solution, location.Location, type, cancellationToken)).Select(p => (p, false)));
            }
        }

        var usages = new List<Usage>();
        foreach (var (place, isDefinition) in found.DistinctBy(f => (f.Place.Path, f.Place.Offset)).Take(MaxUsages))
        {
            var line = place.Text.Lines.GetLineFromPosition(place.Offset);
            usages.Add(new Usage(place.Path, place.Offset, line.LineNumber + 1, place.Offset - line.Start, place.Length, line.ToString(), isDefinition));
        }

        var ordered = usages
            .OrderBy(u => u.Path, StringComparer.OrdinalIgnoreCase)
            .ThenBy(u => u.Offset)
            .ToList();
        return new UsagesResult(symbol.Name, ordered, null);
    }

    static async Task<List<RazorSource.Place>> PlacesAsync(Solution solution, ISymbol symbol, CancellationToken cancellationToken)
    {
        var places = new List<RazorSource.Place>();
        foreach (var location in symbol.OriginalDefinition.Locations)
        {
            if (await RazorSource.PlaceAsync(solution, location, cancellationToken) is { } place)
                places.Add(place);
        }
        return places;
    }
}
