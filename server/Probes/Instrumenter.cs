using Mono.Cecil;
using Mono.Cecil.Cil;

namespace Ide.Server.Probes;

// What to trace in a build: a member of a type, or with Member null every method of the type (for `within`
// filters, which only need to know the call is going on).
public sealed record TraceRequest(string Type, string? Member, TraceOptions Options, bool Emit);

public sealed record TraceOptions(
    object? Args = null,          // "all" | "none" | "count" | string[]
    string? Result = null,        // "value" | "count" | "none"
    IReadOnlyList<string>? Self = null,
    IReadOnlyList<string>? Statics = null,
    int? MaxString = null,
    int? MaxItems = null,
    int? PerSecond = null);

// One method that got a wrapper; its id is what the wrapper passes to Hooks.Enter.
public sealed record InstrumentedMethod(int Id, string Type, string Member, IReadOnlyList<string> Parameters, TraceOptions Options, bool Emit);

public sealed record InstrumentResult(IReadOnlyList<InstrumentedMethod> Methods, IReadOnlyList<string> Skipped);

// Rewrites a built assembly so the requested methods report to Ide.Probe.Hooks. A traced method M keeps its
// name, signature, attributes and overrides, so callers inside and outside the assembly reach it as before;
// its body moves to a private M__ide, and M becomes the wrapper (see Hooks). The person's own build output is
// never touched: this reads it and writes the copy the IDE runs.
public static class Instrumenter
{
    public const string Suffix = "__ide";

    static readonly HashSet<string> CompilerAttributes =
    [
        "System.Runtime.CompilerServices.AsyncStateMachineAttribute",
        "System.Runtime.CompilerServices.IteratorStateMachineAttribute",
        "System.Runtime.CompilerServices.AsyncIteratorStateMachineAttribute",
        "System.Diagnostics.DebuggerStepThroughAttribute",
        "System.Diagnostics.DebuggerHiddenAttribute",
        "System.Runtime.CompilerServices.CompilerGeneratedAttribute",
        "System.Runtime.CompilerServices.NullableContextAttribute",
    ];

    public static InstrumentResult Rewrite(string inputPath, string outputPath, IReadOnlyList<TraceRequest> requests, Func<int> nextId)
    {
        var resolver = new DefaultAssemblyResolver();
        resolver.AddSearchDirectory(Path.GetDirectoryName(inputPath)!);
        using var assembly = AssemblyDefinition.ReadAssembly(inputPath, new ReaderParameters
        {
            ReadingMode = ReadingMode.Immediate,
            AssemblyResolver = resolver,
            ReadSymbols = false,
            InMemory = true,
        });
        var module = assembly.MainModule;
        var hooks = new HookReferences(module);

        var methods = new List<InstrumentedMethod>();
        var skipped = new List<string>();
        var wrapped = new Dictionary<MethodDefinition, MethodDefinition>();

        foreach (var request in requests)
        {
            var type = FindType(module, request.Type);
            if (type == null)
            {
                skipped.Add($"{request.Type}: not in {module.Name}");
                continue;
            }

            var candidates = type.Methods
                .Where(m => request.Member == null ? IsOrdinary(m) : m.Name == request.Member)
                .Where(m => !wrapped.ContainsKey(m) && !wrapped.ContainsValue(m))
                .ToList();
            if (request.Member != null && candidates.Count == 0)
                skipped.Add($"{request.Type}.{request.Member}: no such method");

            foreach (var method in candidates)
            {
                if (WhyNot(method) is { } reason)
                {
                    if (request.Member != null)
                        skipped.Add($"{request.Type}.{method.Name}: {reason}");
                    continue;
                }
                var id = nextId();
                wrapped[method] = Wrap(method, id, request, hooks);
                methods.Add(new InstrumentedMethod(id, request.Type, method.Name.EndsWith(Suffix) ? method.Name[..^Suffix.Length] : method.Name,
                    method.Parameters.Select(p => p.Name).ToList(), request.Options, request.Emit));
            }
        }

        if (wrapped.Count > 0)
        {
            RedirectCalls(module, wrapped);
            module.Attributes &= ~ModuleAttributes.StrongNameSigned;
        }
        assembly.Write(outputPath);
        return new InstrumentResult(methods, skipped);
    }

    // Full names as the runtime has them (Outer+Inner); written with dots, a nested type is found too.
    static TypeDefinition? FindType(ModuleDefinition module, string name)
    {
        static string Normal(string n) => n.Replace('/', '.').Replace('+', '.');
        var wanted = Normal(name);
        return AllTypes(module).FirstOrDefault(t => Normal(t.FullName) == wanted);
    }

    static IEnumerable<TypeDefinition> AllTypes(ModuleDefinition module)
    {
        var pending = new Stack<TypeDefinition>(module.Types);
        while (pending.TryPop(out var type))
        {
            yield return type;
            foreach (var nested in type.NestedTypes)
                pending.Push(nested);
        }
    }

    // What a `within` of the whole type follows: methods the person wrote, not accessors or generated code.
    static bool IsOrdinary(MethodDefinition method) =>
        !method.IsConstructor && !method.IsGetter && !method.IsSetter && !method.IsAddOn && !method.IsRemoveOn
        && !method.Name.Contains('<') && !method.Name.EndsWith(Suffix);

    static string? WhyNot(MethodDefinition method)
    {
        if (!method.HasBody || method.IsAbstract)
            return "has no body";
        if (method.IsConstructor)
            return "constructors are not traced";
        if (method.HasGenericParameters || method.DeclaringType.HasGenericParameters)
            return "generic methods and types are not traced yet";
        if (method.DeclaringType.IsValueType || method.DeclaringType.IsInterface)
            return "only methods of classes are traced";
        if (method.ReturnType is ByReferenceType or PointerType || IsByRefLike(method.ReturnType))
            return "returns a ref, pointer or span";
        if (method.Parameters.Any(p => p.ParameterType is PointerType || p.ParameterType.IsFunctionPointer))
            return "takes a pointer";
        if (method.IsPInvokeImpl || method.IsInternalCall)
            return "is not IL";
        return null;
    }

    // Span-like types cannot be boxed: such an argument is left out of the snapshot.
    static bool IsByRefLike(TypeReference type)
    {
        var element = type is ByReferenceType r ? r.ElementType : type;
        if (element.Namespace == "System" && element.Name is "Span`1" or "ReadOnlySpan`1")
            return true;
        if (element.Module == type.Module && element.Resolve() is { } definition)
            return definition.CustomAttributes.Any(a => a.AttributeType.FullName == "System.Runtime.CompilerServices.IsByRefLikeAttribute");
        return false;
    }

    static MethodDefinition Wrap(MethodDefinition original, int id, TraceRequest request, HookReferences hooks)
    {
        var module = original.Module;
        var wrapper = new MethodDefinition(original.Name, original.Attributes, original.ReturnType)
        {
            HasThis = original.HasThis,
            ExplicitThis = original.ExplicitThis,
            CallingConvention = original.CallingConvention,
            ImplAttributes = original.ImplAttributes,
        };
        foreach (var p in original.Parameters)
        {
            var copy = new ParameterDefinition(p.Name, p.Attributes, p.ParameterType);
            if (p.HasConstant)
                copy.Constant = p.Constant;
            foreach (var a in p.CustomAttributes)
                copy.CustomAttributes.Add(a);
            wrapper.Parameters.Add(copy);
        }
        foreach (var a in original.MethodReturnType.CustomAttributes)
            wrapper.MethodReturnType.CustomAttributes.Add(a);

        // Attributes the person put on it ([HttpGet], [Obsolete], ...) go to the method callers see; the compiler's
        // own stay with the body they describe.
        foreach (var a in original.CustomAttributes.ToList())
        {
            if (CompilerAttributes.Contains(a.AttributeType.FullName))
                continue;
            wrapper.CustomAttributes.Add(a);
            original.CustomAttributes.Remove(a);
        }
        foreach (var o in original.Overrides)
            wrapper.Overrides.Add(o);
        original.Overrides.Clear();

        original.Name += Suffix;
        original.Attributes &= ~(MethodAttributes.MemberAccessMask | MethodAttributes.Virtual | MethodAttributes.NewSlot
            | MethodAttributes.Final | MethodAttributes.Abstract | MethodAttributes.CheckAccessOnOverride);
        original.Attributes |= MethodAttributes.Private | MethodAttributes.HideBySig;
        original.DeclaringType.Methods.Add(wrapper);

        var body = wrapper.Body;
        body.InitLocals = true;
        var il = body.GetILProcessor();
        var objectType = module.TypeSystem.Object;
        var token = new VariableDefinition(objectType);
        var error = new VariableDefinition(hooks.Exception);
        var isVoid = original.ReturnType.MetadataType == MetadataType.Void;
        var result = isVoid ? null : new VariableDefinition(original.ReturnType);
        body.Variables.Add(token);
        body.Variables.Add(error);
        if (result != null)
            body.Variables.Add(result);

        // Hooks.Enter(id, this, args): args only when something reports and wants them.
        il.Emit(OpCodes.Ldc_I4, id);
        il.Emit(original.HasThis ? OpCodes.Ldarg_0 : OpCodes.Ldnull);
        var wantsArgs = request.Emit && wrapper.Parameters.Count > 0 && request.Options.Args is not "none";
        if (wantsArgs)
        {
            il.Emit(OpCodes.Ldc_I4, wrapper.Parameters.Count);
            il.Emit(OpCodes.Newarr, objectType);
            for (var i = 0; i < wrapper.Parameters.Count; i++)
            {
                var parameter = wrapper.Parameters[i];
                var type = parameter.ParameterType;
                var isOut = parameter.IsOut && type is ByReferenceType;
                if (IsByRefLike(type) || isOut)
                    continue;
                il.Emit(OpCodes.Dup);
                il.Emit(OpCodes.Ldc_I4, i);
                il.Emit(OpCodes.Ldarg, parameter);
                if (type is ByReferenceType byRef)
                {
                    type = byRef.ElementType;
                    il.Emit(OpCodes.Ldobj, type);
                }
                if (type.IsValueType || type.IsGenericParameter)
                    il.Emit(OpCodes.Box, type);
                il.Emit(OpCodes.Stelem_Ref);
            }
        }
        else
        {
            il.Emit(OpCodes.Ldnull);
        }
        il.Emit(OpCodes.Call, hooks.Enter);
        il.Emit(OpCodes.Stloc, token);

        // try { try { result = original(args); } catch (Exception e) { Fail; throw; } } finally { Leave; }
        var tryStart = il.Create(OpCodes.Nop);
        il.Append(tryStart);
        if (original.HasThis)
            il.Emit(OpCodes.Ldarg_0);
        foreach (var parameter in wrapper.Parameters)
            il.Emit(OpCodes.Ldarg, parameter);
        il.Emit(OpCodes.Call, original);
        if (result != null)
            il.Emit(OpCodes.Stloc, result);
        var after = il.Create(OpCodes.Ldloc, token);
        il.Emit(OpCodes.Leave, after);

        var catchStart = il.Create(OpCodes.Stloc, error);
        il.Append(catchStart);
        il.Emit(OpCodes.Ldloc, token);
        il.Emit(OpCodes.Ldloc, error);
        il.Emit(OpCodes.Call, hooks.Fail);
        il.Emit(OpCodes.Rethrow);

        var finallyStart = il.Create(OpCodes.Ldloc, token);
        il.Append(finallyStart);
        il.Emit(OpCodes.Call, hooks.Leave);
        il.Emit(OpCodes.Endfinally);

        il.Append(after);
        if (result != null)
        {
            il.Emit(OpCodes.Ldloc, result);
            var exit = new GenericInstanceMethod(hooks.Exit);
            exit.GenericArguments.Add(original.ReturnType);
            il.Emit(OpCodes.Call, exit);
        }
        else
        {
            il.Emit(OpCodes.Call, hooks.ExitVoid);
        }
        il.Emit(OpCodes.Ret);

        body.ExceptionHandlers.Add(new ExceptionHandler(ExceptionHandlerType.Catch)
        {
            TryStart = tryStart,
            TryEnd = catchStart,
            HandlerStart = catchStart,
            HandlerEnd = finallyStart,
            CatchType = hooks.Exception,
        });
        body.ExceptionHandlers.Add(new ExceptionHandler(ExceptionHandlerType.Finally)
        {
            TryStart = tryStart,
            TryEnd = finallyStart,
            HandlerStart = finallyStart,
            HandlerEnd = after,
        });
        return wrapper;
    }

    // Calls inside the assembly point at the method definition itself, which now holds the original body:
    // they go to the wrapper instead (base.M() included), except the wrapper's own call.
    static void RedirectCalls(ModuleDefinition module, Dictionary<MethodDefinition, MethodDefinition> wrapped)
    {
        var wrappers = wrapped.Values.ToHashSet();
        foreach (var type in AllTypes(module))
        {
            foreach (var method in type.Methods)
            {
                if (!method.HasBody || wrappers.Contains(method))
                    continue;
                foreach (var instruction in method.Body.Instructions)
                {
                    if (instruction.Operand is MethodDefinition target && wrapped.TryGetValue(target, out var wrapper))
                        instruction.Operand = wrapper;
                }
            }
        }
    }

    // References to Ide.Probe.Hooks, built by hand: the probe assembly does not have to be found to write them.
    sealed class HookReferences
    {
        public readonly TypeReference Exception;
        public readonly MethodReference Enter;
        public readonly MethodReference Leave;
        public readonly MethodReference Fail;
        public readonly MethodReference ExitVoid;
        public readonly MethodReference Exit;

        public HookReferences(ModuleDefinition module)
        {
            var name = typeof(Ide.Probe.Hooks).Assembly.GetName();
            var probe = module.AssemblyReferences.FirstOrDefault(r => r.Name == name.Name);
            if (probe == null)
            {
                probe = new AssemblyNameReference(name.Name, name.Version);
                module.AssemblyReferences.Add(probe);
            }
            var hooks = new TypeReference("Ide.Probe", "Hooks", module, probe);
            var types = module.TypeSystem;
            Exception = new TypeReference("System", "Exception", module, types.CoreLibrary);

            Enter = Static(hooks, "Enter", types.Object, types.Int32, types.Object, new ArrayType(types.Object));
            Leave = Static(hooks, "Leave", types.Void, types.Object);
            Fail = Static(hooks, "Fail", types.Void, types.Object, Exception);
            ExitVoid = Static(hooks, "ExitVoid", types.Void, types.Object);

            Exit = new MethodReference("Exit", types.Void, hooks) { HasThis = false };
            var t = new GenericParameter("T", Exit);
            Exit.GenericParameters.Add(t);
            Exit.ReturnType = t;
            Exit.Parameters.Add(new ParameterDefinition(types.Object));
            Exit.Parameters.Add(new ParameterDefinition(t));
        }

        static MethodReference Static(TypeReference type, string name, TypeReference returns, params TypeReference[] parameters)
        {
            var method = new MethodReference(name, returns, type) { HasThis = false };
            foreach (var p in parameters)
                method.Parameters.Add(new ParameterDefinition(p));
            return method;
        }
    }
}
