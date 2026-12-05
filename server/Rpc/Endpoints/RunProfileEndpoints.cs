using Ide.Server.Common;
using Ide.Server.RunProfiles;

namespace Ide.Server.Rpc.Endpoints;

public sealed class RunProfileEndpoints(RunProfileAdvisor advisor) : IRpcEndpoint
{
    // Discovery and configuration share it: one Claude call for the dialog at a time.
    readonly LatestOnly calls = new();

    public async Task<RunOptionsDiscovery> DiscoverRunOptions(DiscoverRunOptionsRequest request)
    {
        var cancellationToken = calls.Next();
        try
        {
            return await advisor.DiscoverAsync(request, cancellationToken);
        }
        catch (OperationCanceledException)
        {
            return new RunOptionsDiscovery(false, "Cancelled", null, null, null);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return new RunOptionsDiscovery(false, e.Message, null, null, null);
        }
    }

    public async Task<RunProfileProposal> ProposeRunProfile(ProposeRunProfileRequest request)
    {
        var cancellationToken = calls.Next();
        try
        {
            return await advisor.ProposeAsync(request, cancellationToken);
        }
        catch (OperationCanceledException)
        {
            return new RunProfileProposal(false, "Cancelled", null);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return new RunProfileProposal(false, e.Message, null);
        }
    }

    public async Task<RunProfileReview> ReviewTryRun(ReviewTryRunRequest request)
    {
        var cancellationToken = calls.Next();
        try
        {
            return await advisor.ReviewAsync(request, cancellationToken);
        }
        catch (OperationCanceledException)
        {
            return new RunProfileReview(false, "Cancelled", null, null);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            return new RunProfileReview(false, e.Message, null, null);
        }
    }

    public void CancelRunProfileCall(object? request = null) => calls.Cancel();
}
