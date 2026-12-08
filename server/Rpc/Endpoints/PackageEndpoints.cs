using Ide.Server.Packages;

namespace Ide.Server.Rpc.Endpoints;

public sealed class PackageEndpoints(NuGetPackages packages) : IRpcEndpoint
{
    public IReadOnlyList<InstalledPackage> GetInstalledPackages(object? request = null) => packages.Installed();

    public Task<IReadOnlyList<PackageSearchResult>> SearchPackages(PackageSearchRequest request) =>
        packages.SearchAsync(request.Query, request.Prerelease, CancellationToken.None);

    public Task<IReadOnlyList<string>> GetPackageVersions(PackageRequest request) => packages.VersionsAsync(request.Id, CancellationToken.None);

    public Task<IReadOnlyList<PackageVersion>> GetLatestPackageVersions(LatestPackagesRequest request) =>
        packages.LatestAsync(request.Packages, CancellationToken.None);
}
