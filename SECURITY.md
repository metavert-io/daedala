# Security

## Reporting a vulnerability

Please report security problems privately, through GitHub's private vulnerability reporting: open the repository's
**Security** tab and choose **Report a vulnerability**
([direct link](https://github.com/metavert-io/daedala/security/advisories/new)). Do not open a public issue for them.

Say what you found, which version or commit, how to reproduce it and what an attacker could do with it. The maintainers
will acknowledge the report on the advisory, keep you informed while it is fixed, and credit you in the advisory unless
you ask not to be named.

Daedala is at version 0.x: fixes go into the latest release only.

## What Daedala trusts

Daedala runs on your machine with your permissions. Its security model, in plain words:

- **Projects are trusted one by one.** A project's scenes, its own plugins (its `plugins/` folder, or the folder itself
  when its `package.json` says it is a plugin) and the commands in its `daedala.json` (`cli`, the bakes' `run`,
  `page.build`, `page.shot`, `page.run`, `page.dev`) run only in a project you trust on this machine. A folder is a
  project whether or not it has a `daedala.json`: the project a file belongs to is the deepest folder holding it that has
  a `daedala.json`, a `package.json` or a `daedala.plugins.json`, is in your registry, or that you trusted by hand.
  - A project nested in another (its own `daedala.json`, `package.json` or lockfile, or registered on its own) and a
    package installed under one (anything in `node_modules/<name>`) are projects of their own: the enclosing project's
    trust never covers them, since what they run was never in what you trusted. A folder in a trusted project's
    `plugins/` is that project's own plugin, covered by its trust, unless it has a `daedala.json` of its own.
  - One check decides, wherever the code comes from (a command, the console, an agent): before Daedala imports a scene
    or a project's own plugin, or runs a bake, a page build or a page shot, it looks at where that file really is
    (links followed) and requires the project there to be trusted.
  - A file in no project at all never runs through the console or an agent. On the command line it runs only when you
    say so, with `--allow-loose` (or when you trust the folder that holds it: `daedala project trust <dir>`).
  - A program that imports Daedala itself (a bake script, your own script) is yours: what it loads is up to it.
  - A project you make with `daedala init` (or `init --manifest`), or add by hand with `daedala project add <dir>`, is
    trusted as you make or add it.
  - A project found by `daedala project discover` (with or without `--add`), or cloned or copied from elsewhere, is not.
    You can list it and read its manifest and README, but nothing of it is imported or run: not by `find`, `describe`,
    `catalog` or `doctor`, not by a cook, a bake or a page build, not by the console or an agent. `daedala project trust
    <dir>` first shows exactly what will run, then trusts it; the console asks in a dialog that lists the same.
  - Trust is recorded in `~/.daedala/projects.trust.json` by the project's real path, with a fingerprint of what it
    runs: those commands as they are written, its scene globs and the list of its own plugins. When that changes (a
    pull adds a bake, a plugin folder appears), the project runs nothing until you trust it again. Editing a scene or a
    plugin's code does not change the fingerprint: they are the project's code, and the fingerprint is what runs, not
    what that code does in turn (package.json scripts, a bundler's config).
  - Daedala's own examples (the built-in projects it registers the first time it lists your projects) and its test
    scenes are trusted as part of the install: Daedala's folder, its `examples/` and its `test/`, nothing else put in
    it, and not a package installed under them (`npm install` in an example makes `node_modules/<name>` a project of its
    own, as anywhere else). A git worktree of a trusted project is trusted while it runs the same things; a worktree counts only when git
    made it (its `.git` file and the repository's `worktrees/` entry point at each other), never because a `.git` file
    says so, and a project's worktrees are listed (and the console opens them) only when they are such worktrees.
- **Scenes are code.** A scene is a JavaScript or TypeScript module; cooking it runs it, and the code ops (`wrangle`,
  `fieldwrangle`, `generate`, `kernel`) run the functions it contains. Trust only projects whose scenes you would run as
  programs.
- **A project's commands are its own.** A trusted project's bakes and page commands run as shell commands, as written.
  What Daedala adds to them (a bake's extra arguments, `page.shot`'s URL and file, the command line the console passes
  to a project's `cli`) reaches them as arguments or environment variables, never as shell text; on Windows, where
  cmd.exe cannot be given them safely, a command that needs them is refused.
- **Plugins are code with full access.** A plugin's ops run in the same process as everything else. Daedala never
  installs a plugin from a scene: `daedala plugin add` pins it (a commit, an exact version or a path), hashes every file,
  and shows what it contributes, looked at in a separate Node process that may read only the plugin's own files, may not
  write, start programs or see your environment (Node's permission model: a seatbelt, not a sandbox; the network stays
  open, and the review says so). Trusting it is a separate, explicit step, recorded per machine. A plugin whose files
  change afterwards (an update, a pull, an edit) is refused until you trust it again, and `daedala plugin trust` first
  says which files changed. A pinned plugin may hold no symbolic link that leads out of its files (nor be one, nor sit
  in a linked folder of a repository), its entry, page modules and checks must be files its hash covers, and its code may
  import only its own hashed files, Daedala, and npm dependencies by name; its npm dependencies are outside its hash, as
  they are outside npm's own lockfile review. Reviewing an npm plugin installs a copy in a private temporary folder: the
  project's `package.json` and `node_modules` change only when you trust it. Describing a project's own plugins runs them,
  so it waits until the project is trusted.
  `daedala plugin install` checks every lockfile entry before fetching anything, and does not fetch repositories on
  this machine (`file://`) that a lockfile names. A git entry's `subdir` must be a real folder of the checkout in
  Daedala's store, reached through no link, every time the entry is used; a checkout `plugin add` fetched only to be
  looked at is removed again when you do not trust it. A project's own `plugins/` folder is the project's code: it loads
  when the project is trusted, and only from inside the project: a `plugins/` that is a link out of it lends the project
  nothing, and a folder in it that is a link to somewhere else is that place's code, which loads (and `plugin show`
  hashes or looks at) only when that place is trusted (and, through MCP, inside the root).
- **The MCP server** (`daedala mcp`) speaks over stdio to the agent that started it. It works inside a root (`--root
  <dir>`, else the project holding the working folder, else the working folder): every path a call names must stay
  inside it, and nothing outside it (links followed) is imported or run, whatever path led there; a project above the
  root lends it no plugins (`plugin` and `catalog` refuse a project whose plugins would come from above the root) and
  vouches for nothing in it: a scene runs only when the project it belongs to (the folder with its `daedala.json` or
  `package.json`) is inside the root, so start the server at the project, as it does by default; and it works from the
  root even when started elsewhere. Git's files outside the root (a `.git` file pointing elsewhere) are not read to show
  a branch. Every path a call names is checked where it really is, and the command then runs on that checked path, not on
  the text the call gave (so a link or a `..` in it cannot lead the command anywhere the check did not see); a path that
  names a file to write (`--out`) must be inside the root, never the root itself, and must name a file (not end in `/`,
  `.` or `..`). The call's command line is read once, the way the command will read it, and run exactly as checked: each
  checked path goes back at the word it came from. A plugin's command (`plugin run`) gets its own options and words as
  given, read the same one way: its `--out`, `--dir` and `--daedala` are checked as paths (its `--out` may not be a link,
  which the command could write through); what else it takes as a path, and what its code then does with the file system
  itself, is that plugin's, which runs only once you have trusted it. A process a call starts (a bake, a page build or
  shot) is held to the same root, fixed when Daedala loads in it: what it imports or runs through Daedala (a scene) must
  be inside the root and a trusted project's, what it reads or writes through Daedala stays inside it, and its command
  line (a script running `daedala`) does only what a call may (no `--allow-loose`, no trusting or adding, no look at a
  plugin's code you have not trusted). The root only narrows there: nothing inside it can clear it or take one above it
  (a context of its own, an inherited property, or an MCP server it starts), and the root kept is the folder it named
  when it was given, resolved then. A bake script `daedala bake` starts takes the root before any of its own code runs.
  What that process's own code does with the file system directly, or to its own environment before Daedala loads in it
  (a script that imports another copy of Daedala, or a command that starts a process without the root), is the project's
  code, which runs only once you have trusted the project; no root holds it. What Daedala reads and writes for a
  call stays inside the root too, links followed: the project's params file, its plugin lockfile and the plugins it names
  by a path or finds in a `node_modules` folder (one outside the root is not looked at, hashed or loaded), and everything
  in its `.daedala` folder (the cache, the log, graph snapshots, outputs.json). It runs only its actions (scenes,
  project reading inside the root, bakes, logs, cache, params, catalog, listing and testing plugins), and nothing through
  it adds, installs or trusts a plugin (adding one runs its code to describe it), trusts or adds a project, answers yes
  for you, starts the console or makes a project. Trusting stays your act, in your terminal or the console.

## The console

`daedala console` serves a web app for your projects. Anyone who can use it can cook scenes and run bakes, which is the
same as running commands as you, so it is locked down by default:

- **This machine only, by default.** It listens on 127.0.0.1 (port 4430) unless you pass `--listen`.
- **Pairing, no passwords.** A browser signs in by typing a pairing code that `daedala console pair` (or Enter in the
  console's terminal) prints: 8 letters and digits, good once, for 10 minutes. `daedala console url` prints a one-time
  sign-in link instead, its code in the link's `#fragment` (which browsers never send to a server, a proxy or a log),
  also good once, for 10 minutes. The console prints a live code at start only on a terminal: run as a service, whose
  output goes to a log, it says to run `daedala console pair`. Wrong codes are limited per client (behind a proxy, the
  address the proxy added: the last in `X-Forwarded-For`), and in total (200 in 10 minutes); the machine the console runs
  on is never locked out by wrong codes sent through the proxy or from elsewhere.
- **Sessions: a cookie and a key.** Each browser gets a session cookie (HttpOnly, SameSite=Strict) and a key that the
  console's own pages keep in their storage and send with every request. A cookie belongs to a host name, not a port, so
  every other server on `localhost` (a project's dev server, another user's) receives the console's cookie; on its own
  it opens nothing but project thumbnails. `daedala console devices` lists the signed-in browsers and `revoke` signs one
  out.
- **The token.** The console's token lives in `~/.daedala/console.json` (or `$DAEDALA_HOME`), readable only by you
  (mode 0600, in a 0700 folder). Scripts send it as `Authorization: Bearer`. It is never put in a URL or on a command
  line (`daedala console --open` opens a one-time link through a private file), and it is masked everywhere it is shown.
  `daedala console rotate` makes a new token and signs every browser out.
- **Every request is checked.** Its Host must be one of the console's own names or one you allowed (against DNS
  rebinding). An API call's Origin must be the very origin the request was addressed to, or the public URL's, exactly;
  calls from another site or another origin of this host are refused (when the request's scheme is known, the Origin's
  must match it), and so is a request that changes something without an Origin header (against cross-site request
  forgery). Behind a reverse proxy, `X-Forwarded-For` and
  `X-Forwarded-Proto` are believed only from a proxy on this machine, and only when one is configured.
- **Nothing of an untrusted project runs.** The console lists it and shows its manifest, and asks you to trust it (a
  styled dialog with what it runs) before it cooks, bakes, builds or serves anything of it.
- **Project pages on another origin.** Projects' built pages are served on a separate port, so a page's scripts can
  never use the console's session or call its API. A page opens from the console (View): the console builds it first
  when it is out of date (opening a page's address never builds or bakes anything), only when you pressed View in the
  console (a link from another site to the console's `/open/<project>` shows where the page stands and waits for its
  button), and hands that browser a one-time
  ticket for that page alone, in the link's `#fragment`, which the page address's own page posts back; the page's
  session cookie is SameSite=Strict, so a link from another site does not carry it. (A page on another port of this
  host is the same site to a browser: it can open the page address with the cookie, as a link would, but not read it;
  its fetches there are refused, and the browser keeps one origin from reading another's page.) Only trusted
  projects' pages are served; no page may be framed; the page address lists no
  projects and says nothing of their builds; a page's files are served only from its built folder (and data a bake wrote
  in its public folder), checked on their real paths (no dot files, no links out), and each is sent from the file opened
  at the path checked (never opened by its name again: a link or a pipe put there since is not what is sent). Pages of
  trusted projects share that
  one origin, so a page could read another trusted project's page that the same browser has opened; projects you have
  not trusted never get there.
- **Server mode is opt-in.** `--listen 0.0.0.0` (or one of the machine's addresses) lets other machines reach it. Over
  plain HTTP the console warns that sessions can be read on the network: put an HTTPS reverse proxy in front (Caddy,
  nginx, a tunnel, a private network's own HTTPS) and give its address with `--public-url` (and `--public-view-url` for
  the pages), or pass `--tls-cert` and `--tls-key`. Do not expose the console to the open internet.

## Daedala's own files

`~/.daedala` (or `$DAEDALA_HOME`, or `$XDG_DATA_HOME/daedala`) is private to you: the folder 0700, and the console's
token and sessions, the registry and both trust stores 0600. A home an older version left readable by others is made
private again the next time Daedala writes to it. Cache files, glTF models, streamed caches and lockfiles from a project
are read with bounds checked before anything is allocated, and without reading anything outside the project. A glTF
accessor is bounded by the bytes behind it (one with no data at all, which stands for zeros, by a small fixed cap), a
model makes at most 16.7 million triangles and places at most 262,144 mesh primitives (empty ones count), names at most
256 buffers, and reads at most 1 GB in all: the model file, each buffer file it names (once, however many buffers name
it, as a plain file) and its data: URIs together, each counted before it is read. A plugin's files are hashed one plain file at a time, each counted
against the plugin's size limit before it is read; `cache --prune --stale` reads a project's copy of Daedala (its folder
and its `src`, inside the project, or where the person who trusts it linked them) the same way: its plain `.js` files
only, within fixed limits.

Files a scene names for its ops go through the same check: `load`'s model, `export`'s `.glb`, `machine`'s `out`, the
liquid op's `cache.dir` and the cache op's `dir` stay inside the scene's project (the folder holding its `daedala.json`,
else the scene's own folder; for a graph built in code, the working folder's), links followed at every step, and,
through MCP, inside the server's root. That holds whatever put the path in the setting: the scene's own text, a param from
`--set` or the params file, or an agent's `set`. Files are written by an exclusive temporary file and a rename, never
through a link, a pipe or a device. `writeImage`, `writeVat` and `writeImpostor`, which a program calls itself, write
where the program says, except within an MCP call, where they stay inside the root. A file written is never the folder it
must stay in. A cache file's size and its whole header are checked (the header's text bounded before it is parsed), and
what it holds is held to the cook's limits, before its body is read (`DGEO_LIMITS`); the console's preview of a node
reads its cache file the same way, held to `GEO_LIMITS`, so an untrusted project's cache cannot make it take the
machine's memory.

Paths are compared in one form: each name as the file system holds it. On macOS and Windows, whose volumes ignore case,
`NODE_MODULES` is `node_modules` and `OUT` is `out` to every check (a package's own trust, a plugin's unhashed folders,
the folders a page never serves). A reader of a file a project or a caller chose (a model, a cache file, a project's own
files and its state: the params file, outputs.json, graph snapshots, the cache index, the run log) opens exactly the path
it checked, never resolving it again, and makes sure once it is open that no link came onto that path since; the writers
of the files ops and scripts make (models, pictures, caches, tracks) and of a project's state make the same sure of the
temporary file they write (which may have no other name: a hard link to it is refused, and one made while the data
goes in gets the file emptied), and the run log of the file it adds to. No writer follows a link at its file's own name:
the file is named in its real folder (in the folder a check already resolved, never resolved again), so the rename that
writes it replaces a link there (the run log refuses one); and no folder Daedala makes and fills is a link (a project's
`.daedala/graphs` and a graph's versions folder, the folders `daedala init`, `plugin new` and `daedala demo` write, and
demo's own folder). The files a person asks for (`init`, `plugin new`, `demo`) are written the same way. What Daedala
removes or renames among the files it keeps for a project (old cache entries, old graph versions, rotated logs) it removes
or renames only as a plain file at its own name, in a folder still the one checked, looked at just before. Those checks
are what holds against a process changing a project's folders while Daedala works in them: at most it makes a read or a
write fail, leaves an empty temporary file where a link it swapped in led, or, in the moment between Daedala's look and a
removal or a rename (Node has no `openat`), has a plain file of that very name removed or renamed where a link it swapped
in leads.

What a scene's settings ask an op to make is bounded the same way, so a param an agent sets through MCP cannot make a cook
take the machine's memory or run without end: every setting is held to `SETTING_LIMITS` and its op's own range or shape
when the graph is built; an op checks what it is about to allocate against the node's limits (`GEO_LIMITS`, or the cook's
own, which no setting raises past) before it allocates it; and the loops settings drive are counted. Counted is not
short: within their ranges some settings still ask for a long run (a simulation's seconds at a fine step, many walkers
for many steps, many iterations), which takes hours of the machine's time but no more of its memory; a budget for that
work is still to come.

What Daedala keeps for a project, and the files it reads from one on its own account, go through one check that looks at
where each really is (links followed) before it is opened: the project's `daedala.json` and `package.json` (and a
plugin's or a package's `package.json`, inside its own folder), the params file (a plain file inside the project, never a
link), the plugin lockfile, and the project's `.daedala` folder with its cache, cache index, run log, graph snapshots and
outputs record. A link that leads out of the project is not followed, so a project from elsewhere cannot make Daedala
read, write or delete a file outside it (another project's log, your token) by shipping a link: a `daedala.json` that is
a link out of its project is a broken manifest, and nothing of the file it leads to is read or shown. Each path is
resolved once and that result is what is checked and opened. A path is followed the way the operating system follows
it: one name at a time from the left, every link where it is met (relative to the folder really reached), a `..` from
the folder the walk has reached after the links before it, and a link whose target is not there yet to where it leads,
since a file written through it would land there. These files are opened as plain files only (a pipe or a
device is refused at once, never waited on) and read up to a size cap (4 MB for `daedala.json` and `package.json`; the
console's geometry preview reads a project's own cache files, at most 512 MB each); the run log is added to the same
way, never through a link at its name. A test in the repository fails when
code in `src/` reads, writes, lists or runs anything outside these checks without saying why. One exception, for your
own layout: a project you trust may keep its `.daedala` folder (or its cache) on another disk through a link you made;
Daedala follows it on the command line and in the console, and through MCP only when it stays inside the server's root.
A cache file that is itself a link is never read.

## Upgrading from an earlier build

- **Your projects stay trusted.** The first time this version runs, every project already in your registry (and the git
  worktrees listed under them) is recorded as trusted, as it is then: you added those before project trust existed.
  Projects registered after that by discovery are not.
- **Browsers sign in once more.** Sessions from an older console have no key: sign each browser in again with
  `daedala console pair` (or `daedala console url`'s one-time link). Links with the token in them (`/login?token=`) no
  longer sign anyone in.
- **A project whose own commands changed since** (a bake added, say) asks to be trusted again before it runs.
- **An MCP root inside a project.** `daedala mcp --root <dir>` with a folder below the project's own (its `daedala.json`
  or `package.json` is above the root) no longer runs that project's scenes: give the project's folder as the root (the
  default when the server starts in the project).
- **A folder with its own `package.json` inside a project is its own project.** Scenes kept in such a folder (a `web/`
  page's folder, say, or a `scenes/` folder with a `package.json` of its own) need that folder trusted too: `daedala
  project trust <folder>`. Files under `node_modules` never run as a project's scenes.
- **`export` and `load` stay in the project.** Before this version (0.1.1 included), `export` wrote and `load` read
  wherever their `file` pointed, outside the project and, through MCP, outside the server's root. Now a path that
  leads out of the scene's project (absolute, a `..` that climbs out, a link) is refused with `outside_project` (through
  MCP, `outside_root`); a script that builds a graph in code exports and loads inside its working folder's project. Put
  models in the project, or give a scene file inside the project the graph's `file`.
- **Links out of a project's files.** A params file that is a link, a lockfile or `.daedala` contents that lead out of
  an untrusted project, and anything outside an MCP server's root, are refused with an error saying which file and
  where it leads. A trusted project's `.daedala` (or `.daedala/cache`) linked to another disk keeps working outside MCP.
  A `daedala.json` or `package.json` that is a link out of its project is not read (a link inside the project still
  is), nor is a `plugins/` folder that leads out of it; put the file or folder in the project.
- **Links where Daedala writes.** A project's `.daedala/graphs` that is a link gets no graph snapshots (make it a plain
  folder; a trusted project's `.daedala` linked to another disk still works). `daedala demo` refuses a folder that is a
  link (name the folder it leads to). Through MCP, a plugin command's `--out` that is a link is refused, and `render`'s
  `--out` must end in a file's name. A run log, or one of its rotated files, that is a link stops logging until it is
  deleted.
- **Inside an MCP root, the command line does what an MCP call may.** A bake script (or a page build) started through MCP
  that runs `daedala` with `--allow-loose`, `--trust` or `--yes`, or to trust or add a project or a plugin, make a project
  or start the console, is refused (`not_allowed`); run those in your own terminal.

## Supply chain

Daedala's runtime dependencies are pinned to exact versions in `package.json` and `package-lock.json`. Daedala is not
published to the npm registry: install it from this GitHub repository. A package called `daedala` on the npm registry
is not this project unless this README says so.

- **Install scripts.** Three dependencies run install scripts: `webgpu` (Dawn, for the GPU solvers in Node) fetches the
  prebuilt native library for your platform, and `esbuild` and `fsevents` (macOS only), which come with `vite` for
  building pages, install their native binaries. `npm install --ignore-scripts` skips them; the GPU solvers then have no
  adapter (`daedala doctor` says so) and pages cannot be built, and everything else works. Their own dependencies are
  pinned in `package-lock.json` for an install from this repository.
- **New projects.** `daedala init` in an installed copy writes a dependency on this repository pinned to the release's
  tag (`github:metavert-io/daedala#v<version>`), never the moving default branch.
- **The console's built files.** `dist/console` is built from `console/` and committed. To check it matches the source:
  `cd console && npm ci && npm run build`, then `git diff --exit-code ../dist/console`.
- **Plugins from npm** are installed with `--ignore-scripts`, so fetching one runs none of its code.
