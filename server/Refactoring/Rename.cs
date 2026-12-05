using Ide.Server.Rpc;
using Ide.Server.Views;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Rename;

namespace Ide.Server.Refactoring;

// Rename (Ctrl+R R) with Roslyn's own renamer: every reference in the solution, and the file too when a type is
// renamed whose file has its name.
public sealed class Rename(Proposals proposals, ViewStore views)
{
    public async Task<ChangeProposal> ProposeAsync(Solution solution, Document document, ISymbol symbol, string newName, CancellationToken cancellationToken)
    {
        symbol = symbol.OriginalDefinition;
        newName = newName.Trim();
        if (!symbol.Locations.Any(l => l.IsInSource))
            return Proposals.Refused($"{symbol.Name} is not in this solution");
        if (!SyntaxFacts.IsValidIdentifier(newName))
            return Proposals.Refused($"'{newName}' is not a valid name");
        if (newName == symbol.Name)
            return Proposals.Refused("That is its name already");

        var options = new SymbolRenameOptions(RenameOverloads: false, RenameInStrings: false, RenameInComments: true, RenameFile: true);
        var after = await Renamer.RenameSymbolAsync(solution, symbol, options, newName, cancellationToken);

        var files = after.GetChanges(solution).GetProjectChanges().SelectMany(p => p.GetChangedDocuments()).Count();

        // Views name types and methods in strings, which Roslyn does not rename: they follow once it is applied.
        Action? renameInViews = symbol switch
        {
            INamedTypeSymbol type => () => views.Renamed(Symbols.Metadata(type), null, newName),
            IMethodSymbol { ContainingType: { } owner } => () => views.Renamed(Symbols.Metadata(owner), symbol.Name, newName),
            _ => null,
        };
        return await proposals.ProposeAsync(
            solution, after, document.Id, $"Renamed {symbol.Name} to {newName} in {files} file{(files == 1 ? "" : "s")}", null, [], cancellationToken,
            onApplied: renameInViews);
    }
}
