using Ide.Server.Actions;
using Ide.Server.Refactoring;
using Ide.Server.Rpc;
using Ide.Server.Workspace;
using Microsoft.CodeAnalysis.Text;

namespace Ide.Server.Tests;

public class RoslynActionsTests
{
    static RoslynActions Create() => new(new Proposals(new WorkspaceState(new ClientNotifications())));

    [Fact]
    public async Task A_foreach_converts_to_LINQ()
    {
        var test = TestCode.Create("""
            using System.Collections.Generic;

            class C
            {
                List<int> M(List<int> items)
                {
                    var result = new List<int>();
                    $$foreach (var i in items)
                    {
                        if (i > 2) result.Add(i * 2);
                    }
                    return result;
                }
            }
            """);
        var actions = Create();

        var (_, refactorings) = await actions.ListAsync(test.Document("Test.cs"), new TextSpan(test.Marker("Test.cs"), 0), CancellationToken.None);
        var linq = Assert.Single(refactorings, a => a.Title == "Convert to LINQ");
        var proposal = await actions.ProposeAsync(linq.Id, keep: false, CancellationToken.None);

        Assert.True(proposal.Success, proposal.Message);
        var change = Assert.Single(proposal.Changes);
        Assert.Contains(change.Lines, l => l.Kind == "+" && l.Text.Contains("using System.Linq;"));
        Assert.Contains(change.Lines, l => l.Kind == "+" && l.Text.Contains("where i > 2"));
    }

    [Fact]
    public async Task A_missing_using_is_a_fix()
    {
        var test = TestCode.Create("""
            class C
            {
                void M() { var text = new $$StringBuilder(); }
            }
            """);

        var (fixes, _) = await Create().ListAsync(test.Document("Test.cs"), new TextSpan(test.Marker("Test.cs"), 0), CancellationToken.None);

        Assert.Contains(fixes, a => a.Title == "using System.Text;");
    }
}
