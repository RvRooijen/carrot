using Ide.Server.Rpc;
using Ide.Server.Workspace;
using ProjectInfo = Ide.Server.Rpc.ProjectInfo;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.FindSymbols;

namespace Ide.Server.Search;

// Ctrl+T: files, types and members by name. Roslyn's pattern search also matches camel humps (OS -> OrderService).
public static class SymbolSearch
{
    const int MaxResults = 50;

    public static async Task<IReadOnlyList<SearchResult>> RunAsync(Solution solution, string query, CancellationToken cancellationToken)
    {
        query = query.Trim();
        if (query.Length == 0)
            return [];

        var found = new List<(int Score, int KindOrder, SearchResult Result)>();

        // Everything the explorer shows, so also .razor, .css and .json.
        foreach (var project in Projects(solution))
        {
            foreach (var file in project.Files)
            {
                var score = Score(Path.GetFileName(file), query);
                if (score >= 0)
                    found.Add((score, 2, new SearchResult("file", Path.GetFileName(file), project.Name, file, 0)));
            }
        }

        var symbols = await SymbolFinder.FindSourceDeclarationsWithPatternAsync(solution, query, SymbolFilter.TypeAndMember, cancellationToken);
        foreach (var symbol in symbols)
        {
            if (symbol.IsImplicitlyDeclared || !IsSearchable(symbol))
                continue;

            // What is in the @code of a Razor file is found there, and not in the code generated from it.
            var location = symbol.Locations.FirstOrDefault(l => l.IsInSource);
            if (location == null || await RazorSource.PlaceAsync(solution, location, cancellationToken) is not { Path.Length: > 0 } place)
                continue;

            var score = Score(symbol.Name, query);
            found.Add((score < 0 ? 3 : score, symbol is INamedTypeSymbol ? 0 : 1, new SearchResult(Kind(symbol), symbol.Name, Detail(symbol), place.Path, place.Offset)));
        }

        return found
            .DistinctBy(f => (f.Result.Path, f.Result.Offset, f.Result.Kind))
            .OrderBy(f => f.Score)
            .ThenBy(f => f.KindOrder)
            .ThenBy(f => f.Result.Name.Length)
            .ThenBy(f => f.Result.Name, StringComparer.OrdinalIgnoreCase)
            .Take(MaxResults)
            .Select(f => f.Result)
            .ToList();
    }

    static readonly TimeSpan FilesAreFresh = TimeSpan.FromSeconds(5);
    static (Solution Solution, DateTime At, IReadOnlyList<ProjectInfo> Projects)? last;

    // Reads the project folders, which is too slow to do again for every letter that is typed.
    static IReadOnlyList<ProjectInfo> Projects(Solution solution)
    {
        if (last is { } known && known.Solution == solution && DateTime.UtcNow - known.At < FilesAreFresh)
            return known.Projects;

        var projects = ProjectFiles.Describe(solution);
        last = (solution, DateTime.UtcNow, projects);
        return projects;
    }

    static int Score(string name, string query)
    {
        if (name.Equals(query, StringComparison.OrdinalIgnoreCase)) return 0;
        if (name.StartsWith(query, StringComparison.OrdinalIgnoreCase)) return 1;
        if (name.Contains(query, StringComparison.OrdinalIgnoreCase)) return 2;
        return -1;
    }

    static bool IsSearchable(ISymbol symbol) => symbol switch
    {
        IMethodSymbol method => method.MethodKind == MethodKind.Ordinary,
        INamedTypeSymbol or IPropertySymbol or IFieldSymbol or IEventSymbol => true,
        _ => false,
    };

    static string Kind(ISymbol symbol) => symbol switch
    {
        INamedTypeSymbol { IsRecord: true } => "record",
        INamedTypeSymbol type => type.TypeKind.ToString().ToLowerInvariant(),
        _ => symbol.Kind.ToString().ToLowerInvariant(),
    };

    static string Detail(ISymbol symbol) => symbol switch
    {
        INamedTypeSymbol type => type.ContainingType?.ToDisplayString() ?? type.ContainingNamespace?.ToDisplayString() ?? "",
        IMethodSymbol method => $"{method.ContainingType.Name}({string.Join(", ", method.Parameters.Select(p => p.Type.ToDisplayString(SymbolDisplayFormat.MinimallyQualifiedFormat)))})",
        IPropertySymbol property => $"{property.ContainingType.Name} : {property.Type.ToDisplayString(SymbolDisplayFormat.MinimallyQualifiedFormat)}",
        IFieldSymbol field => $"{field.ContainingType.Name} : {field.Type.ToDisplayString(SymbolDisplayFormat.MinimallyQualifiedFormat)}",
        _ => symbol.ContainingType?.Name ?? "",
    };
}
