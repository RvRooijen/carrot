using System.Text;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Ide.Server.Rpc;
using Microsoft.CodeAnalysis;

namespace Ide.Server.Editor;

// The tooltip on a name: its signature, and its documentation comment as far as there is one,
// for the solution's own code and for libraries (from the XML docs next to their assemblies).
public static partial class Hover
{
    static readonly SymbolDisplayFormat Format = SymbolDisplayFormat.MinimallyQualifiedFormat
        .WithMemberOptions(
            SymbolDisplayMemberOptions.IncludeParameters
            | SymbolDisplayMemberOptions.IncludeType
            | SymbolDisplayMemberOptions.IncludeContainingType
            | SymbolDisplayMemberOptions.IncludeModifiers
            | SymbolDisplayMemberOptions.IncludeRef)
        .WithParameterOptions(
            SymbolDisplayParameterOptions.IncludeType
            | SymbolDisplayParameterOptions.IncludeName
            | SymbolDisplayParameterOptions.IncludeDefaultValue
            | SymbolDisplayParameterOptions.IncludeParamsRefOut)
        .WithKindOptions(SymbolDisplayKindOptions.IncludeTypeKeyword)
        .WithGenericsOptions(SymbolDisplayGenericsOptions.IncludeTypeParameters | SymbolDisplayGenericsOptions.IncludeTypeConstraints);

    public static async Task<string?> MarkdownAsync(Document document, ISymbol symbol, int position, CancellationToken cancellationToken)
    {
        var model = await document.GetSemanticModelAsync(cancellationToken);
        var signature = symbol.ToMinimalDisplayString(model!, position, Format);

        var markdown = new StringBuilder();
        markdown.Append("```csharp\n").Append(Prefix(symbol)).Append(signature).Append("\n```");

        var documentation = Documentation(symbol);
        if (documentation != null)
            markdown.Append("\n\n").Append(documentation);
        return markdown.ToString();
    }

    static string Prefix(ISymbol symbol) => symbol switch
    {
        ILocalSymbol => "(local) ",
        IParameterSymbol => "(parameter) ",
        IRangeVariableSymbol => "(range variable) ",
        IFieldSymbol { IsConst: true } => "(constant) ",
        IFieldSymbol => "(field) ",
        IPropertySymbol => "(property) ",
        IEventSymbol => "(event) ",
        _ => "",
    };

    // Just the summary, for places with little room like signature help.
    public static string? Summary(ISymbol symbol)
    {
        var xml = symbol.GetDocumentationCommentXml(expandIncludes: true);
        if (string.IsNullOrWhiteSpace(xml))
            return null;
        try
        {
            var text = Text(XElement.Parse(xml.Contains("<member") ? xml : $"<member>{xml}</member>").Element("summary"));
            return text.Length > 0 ? text : null;
        }
        catch (System.Xml.XmlException)
        {
            return null;
        }
    }

    static string? Documentation(ISymbol symbol)
    {
        var xml = symbol.GetDocumentationCommentXml(expandIncludes: true);
        // Parameters and type parameters are documented on their method.
        if (string.IsNullOrWhiteSpace(xml) && symbol is IParameterSymbol { ContainingSymbol: { } owner })
            return ParameterDocumentation(owner, symbol.Name);
        if (string.IsNullOrWhiteSpace(xml))
            return null;

        XElement root;
        try
        {
            root = XElement.Parse(xml.Contains("<member") ? xml : $"<member>{xml}</member>");
        }
        catch (System.Xml.XmlException)
        {
            return null;
        }

        var parts = new List<string>();
        if (Text(root.Element("summary")) is { Length: > 0 } summary)
            parts.Add(summary);

        var parameters = root.Elements("param")
            .Select(p => (Name: (string?)p.Attribute("name"), Text: Text(p)))
            .Where(p => p.Name != null && p.Text.Length > 0)
            .Select(p => $"- `{p.Name}`: {p.Text}")
            .ToList();
        if (parameters.Count > 0)
            parts.Add("**Parameters**\n" + string.Join("\n", parameters));

        if (Text(root.Element("returns")) is { Length: > 0 } returns)
            parts.Add($"**Returns** {returns}");

        var exceptions = root.Elements("exception")
            .Select(e => $"- `{Name((string?)e.Attribute("cref"))}`: {Text(e)}")
            .ToList();
        if (exceptions.Count > 0)
            parts.Add("**Exceptions**\n" + string.Join("\n", exceptions));

        return parts.Count > 0 ? string.Join("\n\n", parts) : null;
    }

    public static string? ParameterDocumentation(ISymbol owner, string name)
    {
        var xml = owner.GetDocumentationCommentXml(expandIncludes: true);
        if (string.IsNullOrWhiteSpace(xml))
            return null;
        try
        {
            var root = XElement.Parse(xml.Contains("<member") ? xml : $"<member>{xml}</member>");
            var text = Text(root.Elements("param").FirstOrDefault(p => (string?)p.Attribute("name") == name));
            return text.Length > 0 ? text : null;
        }
        catch (System.Xml.XmlException)
        {
            return null;
        }
    }

    // The text of a doc element, with references turned into code: <see cref="T:System.String"/> becomes `String`.
    static string Text(XElement? element)
    {
        if (element == null)
            return "";

        var text = new StringBuilder();
        foreach (var node in element.Nodes())
        {
            switch (node)
            {
                case XText t:
                    text.Append(t.Value);
                    break;
                case XElement { Name.LocalName: "see" or "seealso" } see:
                    var label = see.Value.Length > 0 ? see.Value : Name((string?)see.Attribute("cref") ?? (string?)see.Attribute("langword") ?? (string?)see.Attribute("href"));
                    text.Append('`').Append(label).Append('`');
                    break;
                case XElement { Name.LocalName: "paramref" or "typeparamref" } reference:
                    text.Append('`').Append((string?)reference.Attribute("name")).Append('`');
                    break;
                case XElement { Name.LocalName: "c" or "code" } code:
                    text.Append('`').Append(code.Value).Append('`');
                    break;
                case XElement { Name.LocalName: "para" or "br" } paragraph:
                    text.Append(Paragraph).Append(Text(paragraph));
                    break;
                case XElement other:
                    text.Append(Text(other));
                    break;
            }
        }
        // XML docs wrap their lines anywhere; only paragraphs are real breaks.
        return string.Join("\n\n", Whitespace().Replace(text.ToString(), " ").Split(Paragraph).Select(p => p.Trim()).Where(p => p.Length > 0));
    }

    // "M:System.String.Join(System.String,System.String[])" -> "String.Join"
    static string Name(string? cref)
    {
        if (string.IsNullOrEmpty(cref))
            return "";
        var name = cref.Length > 2 && cref[1] == ':' ? cref[2..] : cref;
        var parenthesis = name.IndexOf('(');
        if (parenthesis >= 0)
            name = name[..parenthesis];
        var parts = name.Split('.');
        // A type by its own name, a member with its type in front.
        return cref.StartsWith("T:") || parts.Length < 2 ? parts[^1] : string.Join('.', parts[^2..]);
    }

    const char Paragraph = '\u0001';

    [GeneratedRegex(@"\s+")]
    private static partial Regex Whitespace();
}
