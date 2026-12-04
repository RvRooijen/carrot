using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;

namespace Ide.Server.Navigation;

// Go to definition inside library source that SourceLink fetched, like String.cs from the runtime. That file is
// not part of the solution, so it is compiled on its own against the runtime's assemblies: enough to tell what a
// name in it refers to, which SourceLink then finds the source of.
public sealed class LibrarySource(SourceLink sourceLink)
{
    readonly Lazy<IReadOnlyList<MetadataReference>> runtime = new(() =>
        (SourceLink.RuntimeFolder(Environment.Version.Major) ?? [])
            .SelectMany(folder => Directory.EnumerateFiles(folder, "*.dll"))
            .Where(IsManaged)
            .Select(dll => (MetadataReference)MetadataReference.CreateFromFile(dll))
            .ToList());

    // The last file looked at, as hovering with Ctrl asks about the same file again and again.
    (string Path, DateTime Written, CSharpCompilation Compilation, SyntaxTree Tree)? last;

    public bool Handles(string path) => sourceLink.IsDownloaded(path);

    // Line and column are 1-based.
    public async Task<(string Path, int Line, int Column)?> DefinitionAsync(string path, int offset, CancellationToken cancellationToken)
    {
        var (compilation, tree) = Compile(path);
        var model = compilation.GetSemanticModel(tree);
        var root = await tree.GetRootAsync(cancellationToken);

        foreach (var position in new[] { offset, offset - 1 })
        {
            if (position < 0 || position >= root.FullSpan.End)
                continue;
            var token = root.FindToken(position);
            if (!token.Span.Contains(position) || token.Parent == null)
                continue;

            // Internal types of the runtime come back as inaccessible candidates; they are still the right ones.
            var info = model.GetSymbolInfo(token.Parent, cancellationToken);
            var symbol = info.Symbol ?? info.CandidateSymbols.FirstOrDefault() ?? model.GetDeclaredSymbol(token.Parent, cancellationToken);
            if (symbol == null)
                continue;

            var here = symbol.Locations.FirstOrDefault(l => l.IsInSource && l.SourceTree == tree);
            if (here != null)
            {
                var line = here.GetLineSpan().StartLinePosition;
                return (path, line.Line + 1, line.Character + 1);
            }

            var found = await sourceLink.FindAsync(symbol, compilation, cancellationToken);
            return found == null ? null : (found.Path, found.Line, found.Column);
        }
        return null;
    }

    (CSharpCompilation, SyntaxTree) Compile(string path)
    {
        var written = File.GetLastWriteTimeUtc(path);
        if (last is { } cached && cached.Path == path && cached.Written == written)
            return (cached.Compilation, cached.Tree);

        var tree = CSharpSyntaxTree.ParseText(File.ReadAllText(path), CSharpParseOptions.Default.WithLanguageVersion(LanguageVersion.Preview), path);
        var compilation = CSharpCompilation.Create(
            "library-source",
            [tree],
            runtime.Value,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, allowUnsafe: true, nullableContextOptions: NullableContextOptions.Enable)
                .WithMetadataImportOptions(MetadataImportOptions.All));
        last = (path, written, compilation, tree);
        return (compilation, tree);
    }

    static bool IsManaged(string dll)
    {
        try
        {
            using var stream = File.OpenRead(dll);
            using var pe = new System.Reflection.PortableExecutable.PEReader(stream);
            return pe.HasMetadata;
        }
        catch (BadImageFormatException)
        {
            return false;
        }
    }
}
