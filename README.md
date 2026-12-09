# Xenon for Visual Studio Code

Xenon language support for Visual Studio Code, powered by the official `xenon lsp` language server.

## Requirements

- Visual Studio Code 1.96 or newer.
- Xenon installed with `xenon` available in `PATH`.

If Xenon is installed elsewhere, set `xenon.executablePath` to the exact executable path, for example `C:\Tools\Xenon\xenon.exe` or `/usr/local/bin/xenon`.

The installed extension does not require a separate Node.js, npm, TypeScript, or .NET SDK installation. The Xenon distribution itself supplies the compiler and Language Server.

## Features

- Lexical and semantic syntax highlighting.
- Local type inference with `var`: declaration-keyword highlighting and `var` / `readonly var` snippets. With a Xenon compiler that supports `var`, the language server provides keyword completion, inferred-type hover and declaration diagnostics. An initializer is required; `var` is valid only for locals and is not a type.
- Local `using` declarations: highlighting and `using`, `usingptr`, `usingarray`, and `usingalloc` snippets for automatic raw-pointer and heap-array cleanup. Requires a Xenon compiler with `using` declaration support; hover, navigation, rename and diagnostics come from its Language Server.
- User-defined `operator` declarations and contextual `implicit`/`explicit` highlighting; the current Language Server provides operator diagnostics, hover, definition and reference navigation, including selected conversion operators.
- Concurrency syntax highlighting and Language Server intelligence for `atomic<T>`, `threadlocal`, atomic exchange (`<->`), and compare-exchange (`value : expected --> desired`).
- Explicit `move` and `lock` expressions plus `unique<T>`, `shared<T>`, and `weak<T>` ownership-type highlighting; the current Xenon Language Server reports local/parameter/`this`-field use-after-move, stable interprocedural receiver-field effects, hidden interface/virtual effects, known-alias invalidation, restoration, escaping local reference returns, destructor restrictions, generic copyability, weak-access safety, and ownership-aware copy/destruction behavior.
- Raw-memory highlighting and completion cover `malloc`, `calloc`, storage-only `free`, destructor-aware `delete`, and explicit `destruct`, including direct mutable raw-pointer placement and lifetime operations.
- Preview highlighting, completion, hover and definition support for generic parameters, open and nested generic struct references, concrete generic-function and generic-struct specializations, `where` constraints and structural `template` declarations.
- Diagnostics.
- Hover information.
- Completion and signature help.
- Go to definition and type definition.
- Find references and implementations.
- Document outline and workspace symbols.
- Rename.
- Live synchronization of `.xe`, `.xeproj`, and `.xws` changes.

Semantic editor intelligence comes from `xenon lsp`; the extension does not duplicate compiler or project-system logic.

### Using declarations

```xenon
void Example() {
    using var resource = new Resource();
    using Resource* other = new Resource();
    using Resource third = new Resource(); // shorthand for Resource*
    using var values = new int[4];
    resource->Value = 42;
}
```

A `using` declaration requires an initializer and makes the local binding readonly; the pointee remains mutable. Successfully initialized resources are deleted in reverse declaration order on scope exit, including `return`, `break`, `continue` and exceptions. An `await` suspension keeps the resource alive until the async scope exits. Cleanup uses ordinary `delete` semantics, including destructors and the original custom allocator.

Declare an allocator provider before resources that depend on it, so it is released last. Raw aliases retain their usual unsafe lifetime semantics; manually deleting a `using` resource does not cancel its automatic cleanup. Namespace imports such as `using Core;` remain supported.

### Native allocators

Use `allocfield` for an instance field such as `private allocator Heap* _provider;` and `allocctor` for the context constructor that initializes it. The Xenon language server reports reads of the incomplete instance inside `@Type` and assignments to allocator fields after that phase. The `allocator`, `newalloc` and `newallocarray` snippets create allocator declarations and allocation expressions. Allocation operations appear as `+Heap`, `-Heap` and `@Value` in the outline; renaming their identifiers renames the containing type too.

```xenon
allocator Heap {
    +Heap(nuint size, nuint alignment) { return malloc(size, alignment); }
    -Heap(void* block) { free(block); }
}

void Example() {
    Heap* provider = new Heap();
    int* value = new(provider) int(42);
    int[] values = new(provider) int[4];
    delete(values);
    delete(value);
    delete(provider);
}
```

The provider must remain alive until its allocations are released. `delete` uses the original provider; it does not require a provider argument. An allocation context constructor such as `public @Value(Heap* provider)` runs before the ordinary constructor when using `new(provider) Value(...)`. The `allocctor` snippet inserts a public context constructor. Omitting the access modifier makes it private, as with an ordinary constructor. An allocator can use `public @Arena(Heap* parent)` to receive the provider that creates its own instance; its `+Arena` and `-Arena` operations keep their allocation and release meanings.

First-class callables use `function int(int)` and arrow lambdas such as `[offset](int value) => { return value + offset; }`. Capture snippets cover value, move, mutable-borrow and readonly-borrow modes. Raw C-compatible callback pointers remain available as `function int(int)*` with capture-free lambdas. The Xenon Language Server links capture-list and body references to the original local and displays the managed function signature without generated environment details.

`move` is a lifetime transfer, while **relocation** is the physical strategy used by the compiler. Ordinary arrays can be moved: heap arrays transfer their handle, and stack arrays can relocate between compatible local lifetimes inside one function. Returning callee-stack-backed `T[]` remains an intentional lifetime/ABI error; heap-backed, `unique<T[]>`, and `shared<T[]>` results can be return-moved normally.

Receiver fields moved by a method are reflected in the caller's semantic state. Every reachable exit must agree on that state, and interface/virtual dispatch cannot hide a move effect until Xenon gains explicit effect syntax. Contract validation uses the final resolved implementation, including inherited and multi-level interface implementations and generic struct specializations. Reference-return provenance is composed transitively through calls and generic specializations: forwarding caller-owned `T&`/`readonly T&` is valid, while passing a local, its field, a by-value parameter, or a temporary through one or more forwarding calls cannot make it escape safely. Unknown extern or polymorphic provenance is rejected conservatively.

Ownership wrappers support struct, array, and primitive pointees. For example, `unique<int> value = new int(42)` and `shared<byte> value = new byte()` own heap scalars, `*value` accesses them, and `weak<T>` observes a matching `shared<T>`. Use `shared<T> upgraded = lock observer` to attempt acquiring shared ownership from a weak value. Owning operations also require the pointee's complete recursive destructor path to be accessible, so a generated ownership destructor cannot bypass a private destructor.

## Workspaces

Open a folder or multi-root workspace containing any supported Xenon layout:

- loose `.xe` source files;
- a `.xeproj` project;
- an `.xws` workspace.

Only `.xe` is registered as a source-code language. Project and workspace files are watched and forwarded to the Language Server.

Because the current Language Server is single-root, the extension starts one isolated `xenon lsp` process per VS Code workspace folder. Each process receives only the documents and file changes under its own folder. Open `.xe` files outside every workspace folder use a separate standalone client, including when the window already contains one or more project roots. Once created, the standalone client remains safely idle until extension deactivation, participates in restart/configuration changes, and never attaches project-file watchers or claims files owned by workspace folders.

When the VS Code workspace-folder list changes, the extension fully stops and rebuilds every Xenon client. Currently open documents are then synchronized only to the client selected by the new topology. This guarantees clean folder-to-standalone, standalone-to-folder, and nested-root ownership transfers without leaving stale document state in retired Language Servers.

## Commands

Open the Command Palette and run:

- **Xenon: Restart Language Server**
- **Xenon: Show Language Server Output**

## Troubleshooting

### Xenon executable was not found

Confirm that `xenon` runs from a new terminal in the same environment used to launch VS Code. Otherwise, set **Xenon: Executable Path** (`xenon.executablePath`) to the exact executable path and restart the Language Server.

### The server exits or a feature does not respond

Run **Xenon: Show Language Server Output** for technical details, then run **Xenon: Restart Language Server**. Automatic crash-loop restarts are intentionally disabled.

### Changes to executablePath

Changing `xenon.executablePath` while the extension is active stops the current server and starts a fresh `xenon lsp` process.

### Await and resumable functions

The extension highlights `async`, `await`, `resolve` and `reject`, and includes snippets for async functions, await expressions and protocol operators. The language server provides protocol diagnostics, async signatures and keyword completion. The explicit `async` modifier selects completion semantics; `await` is allowed only inside async functions. Async functions without await complete synchronously without a coroutine frame. Awaitable and return types remain ordinary library structs, including for `async Main`.

## Testing the extension

Install the locked dependencies with `npm ci`. Check out the compiler commit recorded in `engineering/compiler-revision.txt`, initialize its LLVM submodule, and build its patched runtime for the host. On Windows x64, use `cmake --build build/win_x64/cmake --config Release --target xenon-llvm-runtime` from the configured compiler checkout.

From the extension repository run the full integration check with the path to that checkout.

```powershell
pwsh -File engineering/check-editor.ps1 -Compiler <compiler-checkout>
```

The run writes its report under `coverage/editor/<run-id>/`. It checks the vocabulary exported from the selected compiler, the generated grammar, scope mappings, unit tests and shared semantic contracts in real VS Code hosts. It also builds a VSIX and exercises the installed extension. To test a newer compiler, update the revision in the extension repository and run the same checks. [Development rules](AGENTS.md)
