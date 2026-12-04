using System.Collections.Concurrent;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Reflection.PortableExecutable;
using System.Text.Json;
using Microsoft.CodeAnalysis;

namespace Ide.Server.Navigation;

// The real source of a symbol outside the solution, the way Rider and Visual Studio find it: the implementation
// assembly's PDB (next to it, embedded, or from a symbol server) says which file and line a method is in, and its
// SourceLink map says where that file is online. Downloads are kept on disk, so a file is fetched once.
public sealed class SourceLink(Ide.Server.Rpc.ClientNotifications notifications)
{
    static readonly string[] SymbolServers = ["https://msdl.microsoft.com/download/symbols", "https://symbols.nuget.org/download/symbols"];
    static readonly Guid SourceLinkKind = new("CC110556-A091-4D38-9FEC-25AB9A351A6A");

    readonly HttpClient http = new() { Timeout = TimeSpan.FromSeconds(20) };
    readonly string cache = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ide", "sources");

    // A file this class downloaded: library source, opened read-only.
    public bool IsDownloaded(string path) =>
        Path.GetFullPath(path).StartsWith(cache + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
    // Per shared framework folder: full type name to the implementation assembly that defines it.
    readonly ConcurrentDictionary<string, Dictionary<string, string>> runtimeIndexes = new();

    // Line and Column are 1-based.
    public sealed record Found(string Path, int Line, int Column);

    public async Task<Found?> FindAsync(ISymbol symbol, Compilation compilation, CancellationToken cancellationToken)
    {
        var type = symbol as INamedTypeSymbol ?? symbol.ContainingType;
        if (type == null)
            return null;
        type = type.OriginalDefinition;

        var assembly = ImplementationAssembly(type, compilation);
        if (assembly == null)
            return null;

        using var pe = new PEReader(File.OpenRead(assembly));
        var metadata = pe.GetMetadataReader();
        var typeHandle = FindType(metadata, type);
        if (typeHandle == null)
            return null;

        using var pdbProvider = await PdbAsync(assembly, pe, cancellationToken);
        if (pdbProvider == null)
            return null;
        var pdb = pdbProvider.GetMetadataReader();

        var map = SourceLinkMap(pdb);
        if (map == null)
            return null;

        var location = MethodLocation(metadata, pdb, typeHandle.Value, symbol);
        if (location == null)
            return null;

        var (document, line) = location.Value;
        var url = Map(map, document);
        if (url == null)
            return null;

        var file = await DownloadAsync(url, cancellationToken);
        if (file == null)
            return null;

        // The PDB points into the body; the declaration is what you want to see. A type or a field has no
        // sequence point of its own at all, so it is looked up in the file.
        var lines = await File.ReadAllLinesAsync(file, cancellationToken);
        line = symbol is IMethodSymbol or IPropertySymbol or IEventSymbol
            ? DeclarationAbove(lines, symbol, line) ?? line
            : DeclarationLine(lines, symbol) ?? line;

        var name = symbol is IMethodSymbol { MethodKind: MethodKind.Constructor } ? symbol.ContainingType.Name : symbol.Name;
        var column = line - 1 < lines.Length ? lines[line - 1].IndexOf(name, StringComparison.Ordinal) + 1 : 1;
        return new Found(file, line, Math.Max(column, 1));
    }

    // The assembly with the code: for the framework that is the shared runtime, not the reference assembly the
    // project compiles against; for a package the lib folder rather than ref.
    string? ImplementationAssembly(INamedTypeSymbol type, Compilation compilation)
    {
        if (compilation.GetMetadataReference(type.ContainingAssembly) is not PortableExecutableReference { FilePath: { } referencePath })
            return null;

        var fullName = FullName(type);
        if (!IsReferenceAssembly(referencePath) && Defines(referencePath, fullName))
            return referencePath;

        var lib = referencePath.Replace($"{Path.DirectorySeparatorChar}ref{Path.DirectorySeparatorChar}", $"{Path.DirectorySeparatorChar}lib{Path.DirectorySeparatorChar}");
        if (lib != referencePath && File.Exists(lib) && Defines(lib, fullName))
            return lib;

        var runtime = RuntimeFolder(type.ContainingAssembly.Identity.Version.Major);
        return runtime != null && RuntimeIndex(runtime).TryGetValue(fullName, out var path) ? path : null;
    }

    // Every shared framework (NETCore, AspNetCore, ...) of the newest installed runtime with the project's major version.
    internal static IReadOnlyList<string>? RuntimeFolder(int major)
    {
        var shared = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(typeof(object).Assembly.Location)!, "..", ".."));
        var folders = Directory.EnumerateDirectories(shared)
            .Select(framework => Directory.EnumerateDirectories(framework)
                .Select(d => (Path: d, Version: Version.TryParse(Path.GetFileName(d).Split('-')[0], out var v) ? v : null))
                .Where(d => d.Version?.Major == major)
                .OrderByDescending(d => d.Version)
                .Select(d => d.Path)
                .FirstOrDefault())
            .OfType<string>()
            .ToList();
        return folders.Count > 0 ? folders : null;
    }

    Dictionary<string, string> RuntimeIndex(IReadOnlyList<string> folders) =>
        runtimeIndexes.GetOrAdd(string.Join("|", folders), _ =>
        {
            var index = new Dictionary<string, string>();
            foreach (var dll in folders.SelectMany(f => Directory.EnumerateFiles(f, "*.dll")))
            {
                try
                {
                    using var pe = new PEReader(File.OpenRead(dll));
                    if (!pe.HasMetadata)
                        continue;
                    var metadata = pe.GetMetadataReader();
                    foreach (var handle in metadata.TypeDefinitions)
                    {
                        var definition = metadata.GetTypeDefinition(handle);
                        if (definition.GetDeclaringType().IsNil)
                            index.TryAdd($"{metadata.GetString(definition.Namespace)}.{metadata.GetString(definition.Name)}".TrimStart('.'), dll);
                    }
                }
                catch (BadImageFormatException)
                {
                    // Native dll.
                }
            }
            return index;
        });

    static string FullName(INamedTypeSymbol type)
    {
        var outer = type;
        while (outer.ContainingType != null)
            outer = outer.ContainingType;
        var ns = outer.ContainingNamespace.IsGlobalNamespace ? "" : outer.ContainingNamespace.ToDisplayString() + ".";
        return ns + outer.MetadataName;
    }

    // Marked with ReferenceAssemblyAttribute, referenced from elsewhere or (in System.Runtime) defined in itself.
    static bool IsReferenceAssembly(string path)
    {
        using var pe = new PEReader(File.OpenRead(path));
        var metadata = pe.GetMetadataReader();
        return metadata.GetAssemblyDefinition().GetCustomAttributes()
            .Select(a => metadata.GetCustomAttribute(a).Constructor)
            .Select(constructor => constructor.Kind switch
            {
                HandleKind.MemberReference when metadata.GetMemberReference((MemberReferenceHandle)constructor).Parent is { Kind: HandleKind.TypeReference } parent
                    => metadata.GetString(metadata.GetTypeReference((TypeReferenceHandle)parent).Name),
                HandleKind.MethodDefinition
                    => metadata.GetString(metadata.GetTypeDefinition(metadata.GetMethodDefinition((MethodDefinitionHandle)constructor).GetDeclaringType()).Name),
                _ => null,
            })
            .Any(name => name == "ReferenceAssemblyAttribute");
    }

    static bool Defines(string path, string fullName)
    {
        using var pe = new PEReader(File.OpenRead(path));
        var metadata = pe.GetMetadataReader();
        return metadata.TypeDefinitions.Any(h =>
        {
            var definition = metadata.GetTypeDefinition(h);
            return definition.GetDeclaringType().IsNil
                && $"{metadata.GetString(definition.Namespace)}.{metadata.GetString(definition.Name)}".TrimStart('.') == fullName;
        });
    }

    // The type's definition, nested types included.
    static TypeDefinitionHandle? FindType(MetadataReader metadata, INamedTypeSymbol type)
    {
        var chain = new Stack<INamedTypeSymbol>();
        for (var t = type; t != null; t = t.ContainingType)
            chain.Push(t);

        var outer = chain.Pop();
        var ns = outer.ContainingNamespace.IsGlobalNamespace ? "" : outer.ContainingNamespace.ToDisplayString();
        TypeDefinitionHandle? current = metadata.TypeDefinitions.Cast<TypeDefinitionHandle?>().FirstOrDefault(h =>
        {
            var definition = metadata.GetTypeDefinition(h!.Value);
            return definition.GetDeclaringType().IsNil
                && metadata.GetString(definition.Name) == outer.MetadataName
                && metadata.GetString(definition.Namespace) == ns;
        });

        while (current != null && chain.Count > 0)
        {
            var nested = chain.Pop();
            current = metadata.GetTypeDefinition(current.Value).GetNestedTypes().Cast<TypeDefinitionHandle?>()
                .FirstOrDefault(h => metadata.GetString(metadata.GetTypeDefinition(h!.Value).Name) == nested.MetadataName);
        }
        return current;
    }

    // The file and line of the symbol's method, or of the type's first method with a sequence point.
    static (string Document, int Line)? MethodLocation(MetadataReader metadata, MetadataReader pdb, TypeDefinitionHandle typeHandle, ISymbol symbol)
    {
        var methodName = symbol switch
        {
            IMethodSymbol m => m.MetadataName,
            IPropertySymbol p => p.GetMethod?.MetadataName ?? p.SetMethod?.MetadataName,
            IEventSymbol e => e.AddMethod?.MetadataName,
            _ => null,
        };
        // Overloads are told apart by their parameter types, compared by metadata name.
        var parameters = (symbol as IMethodSymbol)?.OriginalDefinition.Parameters.Select(p => TypeName(p.Type)).ToList();

        var methods = metadata.GetTypeDefinition(typeHandle).GetMethods().ToList();
        var named = methods.Where(h => metadata.GetString(metadata.GetMethodDefinition(h).Name) == methodName).ToList();
        var exact = parameters == null
            ? named
            : named.Where(h =>
            {
                var signature = metadata.GetMethodDefinition(h).DecodeSignature(new TypeNames(), null);
                return signature.ParameterTypes.SequenceEqual(parameters);
            });

        foreach (var handle in exact.Concat(named).Concat(methods))
        {
            var debug = pdb.GetMethodDebugInformation(MetadataTokens.MethodDebugInformationHandle(MetadataTokens.GetRowNumber(handle)));
            if (debug.SequencePointsBlob.IsNil)
                continue;
            var point = debug.GetSequencePoints().FirstOrDefault(p => !p.IsHidden);
            if (point.Document.IsNil)
                continue;
            return (pdb.GetString(pdb.GetDocument(point.Document).Name), point.StartLine);
        }
        return null;
    }

    static string TypeName(ITypeSymbol type) => type switch
    {
        IArrayTypeSymbol { IsSZArray: true } array => TypeName(array.ElementType) + "[]",
        IArrayTypeSymbol array => TypeName(array.ElementType) + "[,]",
        ITypeParameterSymbol parameter => parameter.TypeParameterKind == TypeParameterKind.Method ? "!!" : "!",
        IPointerTypeSymbol pointer => TypeName(pointer.PointedAtType) + "*",
        INamedTypeSymbol { IsGenericType: true } generic => $"{generic.MetadataName}<{string.Join(",", generic.TypeArguments.Select(TypeName))}>",
        _ => type.MetadataName,
    };

    // The same names from a method signature in metadata.
    sealed class TypeNames : ISignatureTypeProvider<string, object?>
    {
        public string GetPrimitiveType(PrimitiveTypeCode typeCode) => typeCode switch
        {
            PrimitiveTypeCode.IntPtr => "IntPtr",
            PrimitiveTypeCode.UIntPtr => "UIntPtr",
            PrimitiveTypeCode.TypedReference => "TypedReference",
            _ => typeCode.ToString(),
        };
        public string GetTypeFromDefinition(MetadataReader reader, TypeDefinitionHandle handle, byte rawTypeKind) => reader.GetString(reader.GetTypeDefinition(handle).Name);
        public string GetTypeFromReference(MetadataReader reader, TypeReferenceHandle handle, byte rawTypeKind) => reader.GetString(reader.GetTypeReference(handle).Name);
        public string GetTypeFromSpecification(MetadataReader reader, object? context, TypeSpecificationHandle handle, byte rawTypeKind) => reader.GetTypeSpecification(handle).DecodeSignature(this, context);
        public string GetSZArrayType(string elementType) => elementType + "[]";
        public string GetArrayType(string elementType, ArrayShape shape) => elementType + "[,]";
        public string GetByReferenceType(string elementType) => elementType;
        public string GetPointerType(string elementType) => elementType + "*";
        public string GetGenericInstantiation(string genericType, System.Collections.Immutable.ImmutableArray<string> typeArguments) => $"{genericType}<{string.Join(",", typeArguments)}>";
        public string GetGenericMethodParameter(object? context, int index) => "!!";
        public string GetGenericTypeParameter(object? context, int index) => "!";
        public string GetModifiedType(string modifier, string unmodifiedType, bool isRequired) => unmodifiedType;
        public string GetPinnedType(string elementType) => elementType;
        public string GetFunctionPointerType(MethodSignature<string> signature) => "fnptr";
    }

    async Task<MetadataReaderProvider?> PdbAsync(string assembly, PEReader pe, CancellationToken cancellationToken)
    {
        var entries = pe.ReadDebugDirectory();
        var embedded = entries.FirstOrDefault(e => e.Type == DebugDirectoryEntryType.EmbeddedPortablePdb);
        if (embedded.DataSize > 0)
            return pe.ReadEmbeddedPortablePdbDebugDirectoryData(embedded);

        // ReadyToRun images also list the PDB of their native code (.ni.pdb); the portable one is for the IL.
        var codeView = entries.Where(e => e.Type == DebugDirectoryEntryType.CodeView).OrderByDescending(e => e.IsPortableCodeView).FirstOrDefault();
        if (codeView.DataSize == 0)
            return null;
        var data = pe.ReadCodeViewDebugDirectoryData(codeView);
        var pdbName = Path.GetFileName(data.Path);

        var local = Path.ChangeExtension(assembly, ".pdb");
        if (File.Exists(local) && IsPortable(local))
            return MetadataReaderProvider.FromPortablePdbStream(File.OpenRead(local));

        // Portable PDBs are stored under their id with FFFFFFFF in place of the age.
        var key = $"{pdbName}/{data.Guid:N}FFFFFFFF/{pdbName}".ToLowerInvariant();
        var cached = Path.Combine(cache, "symbols", key.Replace('/', Path.DirectorySeparatorChar));
        if (!File.Exists(cached))
        {
            foreach (var server in SymbolServers)
            {
                if (await TryDownloadAsync($"{server}/{key}", cached, cancellationToken))
                    break;
            }
        }
        return File.Exists(cached) && IsPortable(cached) ? MetadataReaderProvider.FromPortablePdbStream(File.OpenRead(cached)) : null;
    }

    static bool IsPortable(string path)
    {
        using var stream = File.OpenRead(path);
        Span<byte> signature = stackalloc byte[4];
        return stream.Read(signature) == 4 && signature.SequenceEqual("BSJB"u8);
    }

    static Dictionary<string, string>? SourceLinkMap(MetadataReader pdb)
    {
        foreach (var handle in pdb.GetCustomDebugInformation(EntityHandle.ModuleDefinition))
        {
            var information = pdb.GetCustomDebugInformation(handle);
            if (pdb.GetGuid(information.Kind) != SourceLinkKind)
                continue;
            using var json = JsonDocument.Parse(pdb.GetBlobBytes(information.Value));
            return json.RootElement.GetProperty("documents").EnumerateObject().ToDictionary(p => p.Name, p => p.Value.GetString()!);
        }
        return null;
    }

    // "C:\src\*" -> "https://raw.githubusercontent.com/org/repo/commit/*"; an entry without * maps one file.
    static string? Map(Dictionary<string, string> map, string document)
    {
        foreach (var (local, remote) in map.OrderByDescending(m => m.Key.Length))
        {
            if (local.EndsWith('*'))
            {
                var prefix = local[..^1];
                if (document.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                    return remote.Replace("*", document[prefix.Length..].Replace('\\', '/'));
            }
            else if (string.Equals(local, document, StringComparison.OrdinalIgnoreCase))
            {
                return remote;
            }
        }
        return null;
    }

    async Task<string?> DownloadAsync(string url, CancellationToken cancellationToken)
    {
        var uri = new Uri(url);
        var file = Path.Combine(cache, uri.Host, Uri.UnescapeDataString(uri.AbsolutePath).TrimStart('/').Replace('/', Path.DirectorySeparatorChar));
        return File.Exists(file) || await TryDownloadAsync(url, file, cancellationToken) ? file : null;
    }

    async Task<bool> TryDownloadAsync(string url, string file, CancellationToken cancellationToken)
    {
        notifications.Progress("sourcelink", $"Downloading {Path.GetFileName(file)}");
        try
        {
            using var response = await http.GetAsync(url, cancellationToken);
            if (!response.IsSuccessStatusCode)
                return false;
            Directory.CreateDirectory(Path.GetDirectoryName(file)!);
            await File.WriteAllBytesAsync(file, await response.Content.ReadAsByteArrayAsync(cancellationToken), cancellationToken);
            return true;
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException && !cancellationToken.IsCancellationRequested)
        {
            Console.Error.WriteLine($"SourceLink: {url}: {e.Message}");
            return false;
        }
        finally
        {
            notifications.Done("sourcelink");
        }
    }

    // From the body's first line up to the signature: the nearest line that names the member.
    static int? DeclarationAbove(string[] lines, ISymbol symbol, int line)
    {
        var name = symbol is IMethodSymbol { MethodKind: MethodKind.Constructor } ? symbol.ContainingType.Name : symbol.Name;
        var pattern = symbol is IMethodSymbol ? $@"\b{System.Text.RegularExpressions.Regex.Escape(name)}\s*[(<]" : $@"\b{System.Text.RegularExpressions.Regex.Escape(name)}\b";
        for (var i = Math.Min(line, lines.Length) - 1; i >= 0 && i >= line - 60; i--)
        {
            if (System.Text.RegularExpressions.Regex.IsMatch(lines[i], pattern))
                return i + 1;
        }
        return null;
    }

    // `class Interlocked`, `int Count`, ... : the first line that declares the name.
    static int? DeclarationLine(string[] lines, ISymbol symbol)
    {
        var pattern = symbol is INamedTypeSymbol
            ? $@"\b(class|struct|interface|record|enum|delegate)\s+{System.Text.RegularExpressions.Regex.Escape(symbol.Name)}\b"
            : $@"\b{System.Text.RegularExpressions.Regex.Escape(symbol.Name)}\b\s*(=|;|\{{)";
        for (var i = 0; i < lines.Length; i++)
        {
            if (System.Text.RegularExpressions.Regex.IsMatch(lines[i], pattern))
                return i + 1;
        }
        return null;
    }
}
