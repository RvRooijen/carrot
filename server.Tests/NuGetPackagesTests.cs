using Ide.Server.Packages;

namespace Ide.Server.Tests;

public class NuGetPackagesTests
{
    [Fact]
    public void Packages_of_a_project_with_their_versions()
    {
        var project = Write("Plain", "App.csproj", """
            <Project Sdk="Microsoft.NET.Sdk">
              <ItemGroup>
                <PackageReference Include="Npgsql" Version="9.0.1" />
                <PackageReference Include="Serilog">
                  <Version>4.0.0</Version>
                </PackageReference>
              </ItemGroup>
            </Project>
            """);

        var found = NuGetPackages.InProject("App", project);

        Assert.Equal([("Npgsql", "9.0.1", false), ("Serilog", "4.0.0", false)], found.Select(p => (p.Id, p.Version, p.Central)));
    }

    [Fact]
    public void A_version_from_central_package_management()
    {
        Write("Central", "Directory.Packages.props", """
            <Project>
              <ItemGroup>
                <PackageVersion Include="Npgsql" Version="9.0.1" />
                <PackageVersion Include="Serilog" Version="4.0.0" />
              </ItemGroup>
            </Project>
            """);
        var project = Write(Path.Combine("Central", "src"), "App.csproj", """
            <Project Sdk="Microsoft.NET.Sdk">
              <ItemGroup>
                <PackageReference Include="Npgsql" />
                <PackageReference Include="Serilog" VersionOverride="4.1.0" />
                <PackageReference Include="Unknown" />
              </ItemGroup>
            </Project>
            """);

        var found = NuGetPackages.InProject("App", project);

        Assert.Equal([("Npgsql", "9.0.1", true), ("Serilog", "4.1.0", false), ("Unknown", "", false)], found.Select(p => (p.Id, p.Version, p.Central)));
    }

    static string Write(string folder, string name, string text)
    {
        var directory = Path.Combine(Path.GetTempPath(), "ide-tests", "nuget", folder);
        Directory.CreateDirectory(directory);
        var path = Path.Combine(directory, name);
        File.WriteAllText(path, text);
        return path;
    }
}
