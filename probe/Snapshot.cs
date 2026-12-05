using System.Collections;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Ide.Probe;

// A value as JSON, with the member names of C#. Only the person's own types are walked into; framework objects
// (an HttpContext, a logger, a Task) are only named, and nothing that could run a query or read a stream is
// enumerated. What is cut short says how long it was:
//
//     { "truncated": true, "kind": "string" | "list" | "bytes", "length": n, "head": ... }
public static class Snapshot
{
    const int MaxDepth = 3;
    const int MaxMembers = 30;

    public static void Write(Utf8JsonWriter w, object? value, MethodConfig limits) =>
        Write(w, value, limits.MaxString, limits.MaxItems, 0, new HashSet<object>(ReferenceEqualityComparer.Instance));

    // Only how long it is: a string's length, a collection's count; null for anything else.
    public static void WriteCount(Utf8JsonWriter w, object? value)
    {
        switch (value)
        {
            case string s: w.WriteNumberValue(s.Length); break;
            case Array a: w.WriteNumberValue(a.Length); break;
            case ICollection c: w.WriteNumberValue(c.Count); break;
            default:
                if (value != null && CountOf(value) is { } count)
                    w.WriteNumberValue(count);
                else
                    w.WriteNullValue();
                break;
        }
    }

    static void Write(Utf8JsonWriter w, object? value, int maxString, int maxItems, int depth, HashSet<object> seen)
    {
        switch (value)
        {
            case null: w.WriteNullValue(); return;
            case string s: WriteString(w, s, maxString); return;
            case bool b: w.WriteBooleanValue(b); return;
            case char c: w.WriteStringValue(c.ToString()); return;
            case Enum e: w.WriteStringValue(e.ToString()); return;
            case byte or sbyte or short or ushort or int or uint or long or ulong:
                w.WriteNumberValue(Convert.ToDecimal(value)); return;
            case float f: WriteDouble(w, f); return;
            case double d: WriteDouble(w, d); return;
            case decimal m: w.WriteNumberValue(m); return;
            case DateTime or DateTimeOffset or TimeSpan or Guid or Uri or Version:
                w.WriteStringValue(value is DateTime dt ? dt.ToString("O") : value is DateTimeOffset dto ? dto.ToString("O") : value.ToString()); return;
            case byte[] bytes:
                WriteTruncated(w, "bytes", bytes.Length, null, 0, 0, 0, seen); return;
            case JsonNode node: WriteJson(w, node.ToJsonString(), maxString); return;
            case JsonElement element: WriteJson(w, element.GetRawText(), maxString); return;
            case JsonDocument document: WriteJson(w, document.RootElement.GetRawText(), maxString); return;
            case Type type: w.WriteStringValue($"<Type {type.Name}>"); return;
            case Delegate or MemberInfo or Stream or Task or CancellationToken or IServiceProvider:
                w.WriteStringValue($"<{Name(value.GetType())}>"); return;
        }

        var valueType = value.GetType();
        if (depth >= MaxDepth || !seen.Add(value))
        {
            w.WriteStringValue(depth >= MaxDepth ? $"<{Name(valueType)}>" : "<cycle>");
            return;
        }

        try
        {
            if (valueType.IsGenericType && valueType.GetGenericTypeDefinition() == typeof(KeyValuePair<,>))
            {
                w.WriteStartObject();
                w.WritePropertyName("Key");
                Write(w, valueType.GetProperty("Key")!.GetValue(value), maxString, maxItems, depth + 1, seen);
                w.WritePropertyName("Value");
                Write(w, valueType.GetProperty("Value")!.GetValue(value), maxString, maxItems, depth + 1, seen);
                w.WriteEndObject();
                return;
            }

            if (value is IDictionary dictionary)
            {
                WriteDictionary(w, dictionary, maxString, maxItems, depth, seen);
                return;
            }

            // Only collections that hold their items: enumerating anything else could run a query.
            if (value is IEnumerable enumerable && (value is ICollection || CountOf(value) != null))
            {
                var count = value is ICollection c ? c.Count : CountOf(value)!.Value;
                if (count > maxItems)
                    WriteTruncated(w, "list", count, enumerable, maxItems, maxString, depth, seen);
                else
                    WriteItems(w, enumerable, maxItems, maxString, depth, seen);
                return;
            }

            if (IsFramework(valueType) && !IsTuple(valueType))
            {
                w.WriteStringValue($"<{Name(valueType)}>");
                return;
            }

            WriteObject(w, value, valueType, maxString, maxItems, depth, seen);
        }
        finally
        {
            seen.Remove(value);
        }
    }

    static void WriteObject(Utf8JsonWriter w, object value, Type type, int maxString, int maxItems, int depth, HashSet<object> seen)
    {
        w.WriteStartObject();
        var written = 0;
        foreach (var member in Members(type))
        {
            if (written++ >= MaxMembers)
                break;
            object? memberValue;
            try
            {
                memberValue = member switch
                {
                    FieldInfo f => f.GetValue(value),
                    PropertyInfo p => p.GetValue(value),
                    _ => null,
                };
            }
            catch (Exception e)
            {
                memberValue = $"<{(e is TargetInvocationException { InnerException: { } inner } ? inner.GetType().Name : e.GetType().Name)}>";
            }
            w.WritePropertyName(member.Name);
            Write(w, memberValue, maxString, maxItems, depth + 1, seen);
        }
        w.WriteEndObject();
    }

    static IEnumerable<MemberInfo> Members(Type type)
    {
        var flags = BindingFlags.Public | BindingFlags.Instance;
        foreach (var field in type.GetFields(flags))
            yield return field;
        foreach (var property in type.GetProperties(flags))
        {
            if (property.GetIndexParameters().Length == 0 && property.GetMethod != null && property.Name != "EqualityContract")
                yield return property;
        }
    }

    static void WriteDictionary(Utf8JsonWriter w, IDictionary dictionary, int maxString, int maxItems, int depth, HashSet<object> seen)
    {
        w.WriteStartObject();
        var i = 0;
        foreach (DictionaryEntry entry in dictionary)
        {
            if (i++ >= maxItems)
            {
                w.WriteString("…", $"{dictionary.Count - maxItems} more");
                break;
            }
            w.WritePropertyName(entry.Key?.ToString() ?? "null");
            Write(w, entry.Value, maxString, maxItems, depth + 1, seen);
        }
        w.WriteEndObject();
    }

    static void WriteItems(Utf8JsonWriter w, IEnumerable items, int maxItems, int maxString, int depth, HashSet<object> seen)
    {
        w.WriteStartArray();
        var i = 0;
        foreach (var item in items)
        {
            if (i++ >= maxItems)
                break;
            Write(w, item, maxString, maxItems, depth + 1, seen);
        }
        w.WriteEndArray();
    }

    static void WriteTruncated(Utf8JsonWriter w, string kind, int length, IEnumerable? head, int maxItems, int maxString, int depth, HashSet<object> seen)
    {
        w.WriteStartObject();
        w.WriteBoolean("truncated", true);
        w.WriteString("kind", kind);
        w.WriteNumber("length", length);
        if (head != null)
        {
            w.WritePropertyName("head");
            WriteItems(w, head, maxItems, maxString, depth, seen);
        }
        w.WriteEndObject();
    }

    static void WriteString(Utf8JsonWriter w, string s, int maxString)
    {
        if (s.Length <= maxString)
        {
            w.WriteStringValue(s);
            return;
        }
        w.WriteStartObject();
        w.WriteBoolean("truncated", true);
        w.WriteString("kind", "string");
        w.WriteNumber("length", s.Length);
        w.WriteString("head", s[..maxString]);
        w.WriteEndObject();
    }

    static void WriteJson(Utf8JsonWriter w, string json, int maxString)
    {
        if (json.Length <= maxString)
            w.WriteRawValue(json, skipInputValidation: true);
        else
            WriteString(w, json, maxString);
    }

    static void WriteDouble(Utf8JsonWriter w, double d)
    {
        if (double.IsFinite(d))
            w.WriteNumberValue(d);
        else
            w.WriteStringValue(d.ToString());
    }

    // IReadOnlyCollection<T>.Count, for collections that are not ICollection.
    static int? CountOf(object value)
    {
        foreach (var i in value.GetType().GetInterfaces())
        {
            if (i.IsGenericType && i.GetGenericTypeDefinition() == typeof(IReadOnlyCollection<>))
                return (int?)i.GetProperty("Count")!.GetValue(value);
        }
        return null;
    }

    static bool IsFramework(Type type)
    {
        var ns = type.Namespace ?? "";
        return ns == "System" || ns.StartsWith("System.") || ns == "Microsoft" || ns.StartsWith("Microsoft.");
    }

    static bool IsTuple(Type type) => type.IsGenericType && typeof(ITuple).IsAssignableFrom(type);

    static string Name(Type type)
    {
        if (!type.IsGenericType)
            return type.Name;
        var name = type.Name;
        var tick = name.IndexOf('`');
        return $"{(tick > 0 ? name[..tick] : name)}<{string.Join(", ", type.GetGenericArguments().Select(Name))}>";
    }
}
