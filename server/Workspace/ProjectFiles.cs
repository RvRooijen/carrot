using Ide.Server.Rpc;
using ProjectInfo = Ide.Server.Rpc.ProjectInfo;
using Microsoft.CodeAnalysis;

namespace Ide.Server.Workspace;

// What the solution explorer shows per project: its Roslyn documents plus everything else in its folder.
public static class ProjectFiles
{
    const int MaxFilesPerProject = 5000;

    public static IReadOnlyList<ProjectInfo> Describe(Solution solution)
    {
        var projectDirectories = solution.Projects
            .Select(p => Path.GetDirectoryName(p.FilePath))
            .OfType<string>()
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

        return solution.Projects
            .OrderBy(p => p.Name)
            .Select(p =>
            {
                var directory = Path.GetDirectoryName(p.FilePath) ?? "";
                var documents = p.Documents.Select(d => d.FilePath).OfType<string>().Where(f => !IsBuildOutput(f));
                var files = directory.Length > 0 ? InFolder(directory, projectDirectories) : [];
                var runnable = p.CompilationOptions?.OutputKind is OutputKind.ConsoleApplication or OutputKind.WindowsApplication
                    && !IsTestProject(p);
                var references = p.ProjectReferences.Select(r => solution.GetProject(r.ProjectId)?.Name).OfType<string>().Order().ToList();
                return new ProjectInfo(p.Name, p.FilePath ?? "", directory, runnable, documents.Concat(files).Distinct(StringComparer.OrdinalIgnoreCase).Order().ToList(), references);
            })
            .ToList();
    }

    static readonly string[] TestFrameworks = ["nunit.framework", "xunit.core", "xunit.v3.core", "Microsoft.VisualStudio.TestPlatform.TestFramework", "TUnit.Core"];

    // Test projects build an executable with the newer test platforms, but are started with dotnet test.
    static bool IsTestProject(Project project) =>
        project.MetadataReferences
            .OfType<PortableExecutableReference>()
            .Select(r => Path.GetFileNameWithoutExtension(r.FilePath))
            .Any(name => TestFrameworks.Contains(name, StringComparer.OrdinalIgnoreCase));

    // Generated sources under obj and bin are not the person's code.
    public static bool IsBuildOutput(string path)
    {
        var separator = Path.DirectorySeparatorChar;
        return path.Contains($"{separator}obj{separator}") || path.Contains($"{separator}bin{separator}");
    }

    // Everything in the project folder, skipping build output, hidden folders and folders of other projects.
    static List<string> InFolder(string directory, IReadOnlySet<string> projectDirectories)
    {
        var files = new List<string>();
        var pending = new Stack<string>([directory]);

        while (pending.TryPop(out var current) && files.Count < MaxFilesPerProject)
        {
            try
            {
                files.AddRange(Directory.GetFiles(current));
                foreach (var sub in Directory.GetDirectories(current))
                {
                    var name = Path.GetFileName(sub);
                    if (name.StartsWith('.') || name is "bin" or "obj" or "node_modules" || projectDirectories.Contains(sub))
                        continue;
                    pending.Push(sub);
                }
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                // Unreadable folder, leave it out.
            }
        }

        return files;
    }
}
