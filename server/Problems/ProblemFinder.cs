using Ide.Server.Rpc;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;

namespace Ide.Server.Problems;

// Compiler diagnostics from Roslyn's in-memory solution, so they follow the editor without saving or building.
public static class ProblemFinder
{
    const int MaxSolutionDiagnostics = 500;

    // Everything for one file, including hidden ones that mark unnecessary code (unused usings) so they can be faded.
    public static async Task<IReadOnlyList<DiagnosticInfo>> ForDocumentAsync(Document document, CancellationToken cancellationToken)
    {
        var model = await document.GetSemanticModelAsync(cancellationToken);
        return model!.GetDiagnostics(cancellationToken: cancellationToken)
            .Where(d => d.Severity != DiagnosticSeverity.Hidden || IsUnnecessary(d))
            .Select(d => ToInfo(d, document.FilePath!))
            // The parser's error recovery can report the same syntax error twice.
            .DistinctBy(d => (d.Id, d.Start, d.Length, d.Message))
            .ToList();
    }

    // Errors and warnings across the solution, errors first.
    public static async Task<IReadOnlyList<DiagnosticInfo>> ForSolutionAsync(Solution solution, CancellationToken cancellationToken)
    {
        var found = new List<DiagnosticInfo>();

        foreach (var project in solution.Projects)
        {
            var compilation = await project.GetCompilationAsync(cancellationToken);
            if (compilation == null)
                continue;

            foreach (var diagnostic in compilation.GetDiagnostics(cancellationToken))
            {
                var path = diagnostic.Location.SourceTree?.FilePath;
                if (diagnostic.Severity < DiagnosticSeverity.Warning || !diagnostic.Location.IsInSource || string.IsNullOrEmpty(path) || ProjectFiles.IsBuildOutput(path))
                    continue;

                found.Add(ToInfo(diagnostic, path));
            }
        }

        return found
            .DistinctBy(d => (d.Path, d.Start, d.Id))
            .OrderBy(d => d.Severity == "error" ? 0 : 1)
            .ThenBy(d => d.Path, StringComparer.OrdinalIgnoreCase)
            .ThenBy(d => d.Start)
            .Take(MaxSolutionDiagnostics)
            .ToList();
    }

    static DiagnosticInfo ToInfo(Diagnostic diagnostic, string path)
    {
        var span = diagnostic.Location.SourceSpan;
        var position = diagnostic.Location.GetLineSpan().StartLinePosition;
        return new DiagnosticInfo(
            path,
            diagnostic.Id,
            diagnostic.Severity switch
            {
                DiagnosticSeverity.Error => "error",
                DiagnosticSeverity.Warning => "warning",
                DiagnosticSeverity.Info => "info",
                _ => "hidden",
            },
            diagnostic.GetMessage(),
            span.Start,
            span.Length,
            position.Line + 1,
            position.Character + 1,
            IsUnnecessary(diagnostic));
    }

    static bool IsUnnecessary(Diagnostic diagnostic) =>
        diagnostic.Descriptor.CustomTags.Contains(WellKnownDiagnosticTags.Unnecessary);
}
