using Ide.Server.Generate;
using Ide.Server.Refactoring;
using Microsoft.CodeAnalysis;

namespace Ide.Server.Tests;

public class DependencyTests
{
    [Fact]
    public async Task A_name_used_before_it_exists_is_a_dependency_to_create()
    {
        var test = TestCode.Create("""
            public class ReportService
            {
                public string Export(string format) => _$$exporterFactory.Create(format).ToString();
            }
            """);

        var target = await DependencyTarget.FindAsync(test.Document("Test.cs"), test.Marker("Test.cs"), CancellationToken.None);

        Assert.NotNull(target);
        Assert.Equal("_exporterFactory", target.Name);
        Assert.Equal("IExporterFactory", target.SuggestedInterface);
    }

    [Fact]
    public async Task A_known_name_is_not_a_dependency_to_create()
    {
        var test = TestCode.Create("""
            public class C
            {
                private readonly string name = "";
                public int M() => $$name.Length;
            }
            """);

        Assert.Null(await DependencyTarget.FindAsync(test.Document("Test.cs"), test.Marker("Test.cs"), CancellationToken.None));
    }

    [Fact]
    public async Task The_registration_goes_next_to_the_one_of_the_class_that_uses_it()
    {
        var test = TestCode.Create(
            ("Service.cs", "public class ReportService { }"),
            ("Setup.cs", """
                using Microsoft.Extensions.DependencyInjection;
                public static class Setup
                {
                    public static void Add(IServiceCollection services)
                    {
                        services.AddSingleton<Other>();
                        services.AddScoped<ReportService>();
                    }
                }
                public class Other { }
                """));
        var model = await test.Document("Service.cs").GetSemanticModelAsync();
        var consumer = model!.Compilation.GetTypeByMetadataName("ReportService")!;

        var anchor = await DependencyRegistration.FindAsync(test.Solution, consumer, CancellationToken.None);

        Assert.NotNull(anchor);
        Assert.Equal("AddScoped", anchor.Lifetime);
        Assert.Equal("services", anchor.Receiver);
    }

    [Fact]
    public async Task Types_that_exist_validate_and_others_do_not()
    {
        var test = TestCode.Create("""
            using System.Collections.Generic;
            class Order { }
            class C { $$ }
            """);

        var valid = await TypeLookup.ValidateAsync(test.Document("Test.cs"), test.Marker("Test.cs"), ["Order", "List<Order>", "Nope", "List<Nope>"], CancellationToken.None);

        Assert.Equal([true, true, false, false], valid);
    }
}
