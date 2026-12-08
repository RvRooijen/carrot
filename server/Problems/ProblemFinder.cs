using Ide.Server.Rpc;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.Text;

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

    // For a Razor file: what the compiler says about the code generated from it, at the place it has in the file.
    public static async Task<IReadOnlyList<DiagnosticInfo>> ForRazorAsync(RazorSource.Mapping razor, string path, CancellationToken cancellationToken)
    {
        var model = await razor.Generated.GetSemanticModelAsync(cancellationToken);
        var found = new List<DiagnosticInfo>();
        foreach (var diagnostic in model!.GetDiagnostics(cancellationToken: cancellationToken))
        {
            if (diagnostic.Severity == DiagnosticSeverity.Hidden && !IsUnnecessary(diagnostic))
                continue;
            if (razor.ToRazor(diagnostic.Location.SourceSpan) is { } span)
                found.Add(ToInfo(diagnostic, path, span, razor.Text));
        }
        return found.DistinctBy(d => (d.Id, d.Start, d.Length, d.Message)).ToList();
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
                if (diagnostic.Severity < DiagnosticSeverity.Warning || !diagnostic.Location.IsInSource)
                    continue;

                // In code generated from a Razor file it is in that file, or nowhere when the generator wrote it.
                if (await RazorSource.PlaceAsync(solution, diagnostic.Location, cancellationToken) is { } place && !string.IsNullOrEmpty(place.Path))
                    found.Add(ToInfo(diagnostic, place.Path, new TextSpan(place.Offset, place.Length), place.Text));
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

    static DiagnosticInfo ToInfo(Diagnostic diagnostic, string path) =>
        ToInfo(diagnostic, path, diagnostic.Location.SourceSpan, diagnostic.Location.SourceTree!.GetText());

    // span: where it is in the text of the file at path.
    static DiagnosticInfo ToInfo(Diagnostic diagnostic, string path, TextSpan span, SourceText text)
    {
        var position = text.Lines.GetLinePosition(span.Start);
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
