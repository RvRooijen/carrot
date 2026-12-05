using Ide.Server.Views;
using Ide.Server.Refactoring;
using Ide.Server.Rpc;
using Ide.Server.Workspace;

namespace Ide.Server.Tests;

public class SafeDeleteTests
{
    static async Task<ChangeProposal> Propose(TestCode test, string file, SafeDeleteRequest? request = null)
    {
        var safeDelete = new SafeDelete(new Proposals(new WorkspaceState(new ClientNotifications())));
        var symbol = await test.SymbolAtMarkerAsync(file);
        return await safeDelete.ProposeAsync(test.Solution, test.Document(file), symbol, request ?? new SafeDeleteRequest(file, test.Marker(file)), CancellationToken.None);
    }

    static string After(ChangeProposal proposal, string file) =>
        string.Join("\n", proposal.Changes.Single(c => c.Path.EndsWith(file)).Lines.Where(l => l.Kind != "-").Select(l => l.Text));

    [Fact]
    public async Task An_unused_field_goes_without_anything_breaking()
    {
        var test = TestCode.Create("""
            class C
            {
                private int $$unused;
                private int used;
                int M() => used;
            }
            """);

        var proposal = await Propose(test, "Test.cs");

        Assert.Empty(proposal.Usages);
        Assert.Contains(proposal.Changes.Single().Lines, l => l.Kind == "-" && l.Text.Contains("unused"));
    }

    [Fact]
    public async Task Lines_that_use_it_go_along_and_what_they_declared_is_followed()
    {
        var test = TestCode.Create("""
            class Service { public int Value() => 1; }
            class C
            {
                private readonly $$Service service = new();
                int M()
                {
                    var v = service.Value();
                    var doubled = v * 2;
                    return 3;
                }
            }
            """);

        var proposal = await Propose(test, "Test.cs");

        Assert.Empty(proposal.Usages);
        Assert.Contains(proposal.Lines!, l => l.Label.StartsWith("var v") && l.Included);
        Assert.Contains(proposal.Lines!, l => l.Label.StartsWith("var doubled") && l.Included);
    }

    [Fact]
    public async Task An_unticked_line_stays_and_is_reported_as_breaking()
    {
        var test = TestCode.Create("""
            class C
            {
                private int $$count;
                void M() { count++; }
            }
            """);

        var first = await Propose(test, "Test.cs");
        var line = Assert.Single(first.Lines!);
        var second = await Propose(test, "Test.cs", new SafeDeleteRequest("Test.cs", test.Marker("Test.cs"), Keep: [line.Id]));

        Assert.False(Assert.Single(second.Lines!).Included);
        Assert.Single(second.Usages);
    }

    [Fact]
    public async Task A_parameter_goes_from_every_call_including_named_arguments()
    {
        var test = TestCode.Create(
            ("Calc.cs", """
                class Calc
                {
                    public int Add(int a, int b, int $$scale) => a + b;
                    int Twice(int x) => Add(x, x, 3);
                }
                """),
            ("User.cs", """
                class User
                {
                    int Go() => new Calc().Add(1, 2, scale: 4);
                }
                """));

        var proposal = await Propose(test, "Calc.cs");

        Assert.Empty(proposal.Usages);
        Assert.Contains("public int Add(int a, int b) => a + b;", After(proposal, "Calc.cs"));
        Assert.Contains("Add(x, x)", After(proposal, "Calc.cs"));
        Assert.Contains("Add(1, 2)", After(proposal, "User.cs"));
    }

    [Fact]
    public async Task Deleting_an_interface_takes_its_registration_injection_and_base_type()
    {
        var test = TestCode.Create(
            ("IFoo.cs", """
                public interface $$IFoo { int Get(); }
                """),
            ("Foo.cs", """
                public class Foo : IFoo { public int Get() => 1; }
                """),
            ("Consumer.cs", """
                public class Consumer(IFoo foo)
                {
                    public void Run()
                    {
                        var value = foo.Get();
                    }
                }
                """),
            ("Setup.cs", """
                using Microsoft.Extensions.DependencyInjection;
                public static class Setup
                {
                    public static void Add(IServiceCollection services)
                    {
                        services.AddScoped<IFoo, Foo>();
                    }
                }
                """));

        var proposal = await Propose(test, "IFoo.cs");

        Assert.Empty(proposal.Usages);
        Assert.Contains(proposal.Lines!, l => l.Label.Contains("services.AddScoped<IFoo, Foo>()"));
        Assert.Contains(proposal.Lines!, l => l.Location.Path.EndsWith("Consumer.cs") && l.Label.Contains("IFoo foo"));
        Assert.Contains(proposal.Lines!, l => l.Label.StartsWith("var value"));
        Assert.Contains("public class Foo { public int Get() => 1; }", After(proposal, "Foo.cs"));
        Assert.Contains(proposal.DeletedFiles, f => f.EndsWith("IFoo.cs"));
    }

    [Fact]
    public async Task A_file_left_empty_stays_when_that_is_unticked()
    {
        var test = TestCode.Create(("Leftover.cs", "public class $$Leftover { }"));

        var removed = await Propose(test, "Leftover.cs");
        var kept = await Propose(test, "Leftover.cs", new SafeDeleteRequest("Leftover.cs", test.Marker("Leftover.cs"), RemoveEmptyFiles: false));

        Assert.Single(removed.DeletedFiles);
        Assert.Empty(kept.DeletedFiles);
        Assert.Single(kept.EmptyFiles!);
    }

    [Fact]
    public async Task Private_members_only_the_deleted_code_used_are_suggested()
    {
        var test = TestCode.Create("""
            class C
            {
                private int shared = 1;
                public int $$Build(int x) => Scale(x) + shared;
                public int Other() => shared;
                private int Scale(int x) => x * 2;
            }
            """);

        var proposal = await Propose(test, "Test.cs");

        var suggestion = Assert.Single(proposal.Suggestions!);
        Assert.Contains("Scale", suggestion.Label);
        Assert.False(suggestion.Included);
    }
}

public class RenameTests
{
    [Fact]
    public async Task Renaming_a_method_changes_every_call()
    {
        var test = TestCode.Create(
            ("Calc.cs", "public class Calc { public int $$Add(int a, int b) => a + b; }"),
            ("User.cs", "public class User { int Go() => new Calc().Add(1, 2); }"));
        var workspace = new WorkspaceState(new ClientNotifications());
        var rename = new Rename(new Proposals(workspace), new ViewStore(workspace));

        var proposal = await rename.ProposeAsync(test.Solution, test.Document("Calc.cs"), await test.SymbolAtMarkerAsync("Calc.cs"), "Sum", CancellationToken.None);

        Assert.True(proposal.Success);
        Assert.Contains(proposal.Changes, c => c.Path.EndsWith("User.cs") && c.Lines.Any(l => l.Kind == "+" && l.Text.Contains("new Calc().Sum(1, 2)")));
    }

    [Fact]
    public async Task An_invalid_name_is_refused()
    {
        var test = TestCode.Create("public class $$Calc { }");
        var workspace = new WorkspaceState(new ClientNotifications());
        var rename = new Rename(new Proposals(workspace), new ViewStore(workspace));

        var proposal = await rename.ProposeAsync(test.Solution, test.Document("Test.cs"), await test.SymbolAtMarkerAsync(), "1abc", CancellationToken.None);

        Assert.False(proposal.Success);
    }
}
