using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.FindSymbols;
using Microsoft.CodeAnalysis.Host.Mef;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Tests;

// A solution in memory from a few C# files, with the runtime and DI abstractions referenced. `$$` in a file marks
// a position the test is about; it is taken out of the text.
public sealed class TestCode
{
    public required Solution Solution { get; init; }
    public required IReadOnlyDictionary<string, DocumentId> Documents { get; init; }
    public required IReadOnlyDictionary<string, int> Markers { get; init; }

    public Document Document(string name) => Solution.GetDocument(Documents[name])!;
    public int Marker(string name) => Markers[name];

    static readonly Lazy<IReadOnlyList<MetadataReference>> References = new(() =>
        ((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!)
            .Split(Path.PathSeparator)
            .Append(typeof(Microsoft.Extensions.DependencyInjection.IServiceCollection).Assembly.Location)
            .Distinct()
            .Select(path => (MetadataReference)MetadataReference.CreateFromFile(path))
            .ToList());

    public static TestCode Create(params (string Name, string Code)[] files)
    {
        var workspace = new AdhocWorkspace(MefHostServices.DefaultHost);
        var projectId = ProjectId.CreateNewId();
        var root = Path.Combine(Path.GetTempPath(), "ide-tests");

        var solution = workspace.CurrentSolution.AddProject(ProjectInfo.Create(
            projectId, VersionStamp.Create(), "Test", "Test", LanguageNames.CSharp,
            filePath: Path.Combine(root, "Test.csproj"),
            compilationOptions: new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, nullableContextOptions: NullableContextOptions.Enable),
            parseOptions: new CSharpParseOptions(LanguageVersion.Preview),
            metadataReferences: References.Value));

        var documents = new Dictionary<string, DocumentId>();
        var markers = new Dictionary<string, int>();
        foreach (var (name, code) in files)
        {
            var marker = code.IndexOf("$$", StringComparison.Ordinal);
            if (marker >= 0)
                markers[name] = marker;
            var id = DocumentId.CreateNewId(projectId);
            solution = solution.AddDocument(id, name, SourceText.From(code.Replace("$$", "")), filePath: Path.Combine(root, name));
            documents[name] = id;
        }

        return new TestCode { Solution = solution, Documents = documents, Markers = markers };
    }

    public static TestCode Create(string code) => Create(("Test.cs", code));

    public async Task<ISymbol> SymbolAtMarkerAsync(string name = "Test.cs") =>
        (await SymbolFinder.FindSymbolAtPositionAsync(Document(name), Marker(name)))!;

    public static async Task<string> TextAsync(Document document) => (await document.GetTextAsync()).ToString();
}
