# Boxes for macOS

A native SwiftUI client for the Agent Factory API. It does what the web app does: chats, projects,
the side panel with changes, requests, side chats, documents and sub-agents, publishing, Reviews,
Jira, skills, plugins and memory. It talks to the same `/v1` API, so the two can be used side by
side.

## Run it

You need Xcode 16 or newer and macOS 15 or newer. There are no package dependencies.

1. Start a server. For a local one, see [docs/local.md](../../docs/local.md).
2. Open `apps/macos/Boxes.xcodeproj` in Xcode and run the `Boxes` scheme.

Or build from the repository root:

```sh
xcodebuild -project apps/macos/Boxes.xcodeproj -scheme Boxes -configuration Debug build
```

The app connects to `http://127.0.0.1:8080` by default. A local server that uses local sign-in
needs no token. For any other server, open Settings (⌘,) and enter its address, then sign in the
way that server offers, or with an API token or a GitLab access token. The sign-in is kept in the
login keychain, one per server.

macOS asks before the app uses the microphone for dictation or shows notifications.

The project signs ad hoc with no team set. Set your own team in the target's Signing settings if
you want to archive or distribute it.

## Keyboard shortcuts

⌘/ shows this list in the app, and ⌘K searches chats and commands.

| Shortcut   | Action                            |
| ---------- | --------------------------------- |
| ⌘N         | New chat                          |
| ⌘K         | Search chats and commands         |
| ⌘,         | Settings                          |
| ⇧⌘T        | Change theme, with a live preview |
| ⌃⌘S        | Show or hide the sidebar          |
| ⌥⌘B        | Show or hide the side panel       |
| ⌘R         | Refresh                           |
| ⌘/         | Keyboard shortcuts                |
| ⌥⌘↓ or ⌃⇥  | Next chat                         |
| ⌥⌘↑ or ⌃⇧⇥ | Previous chat                     |
| ⌘1 to ⌘9   | Open that chat in the sidebar     |
| ⌘L         | Focus the message box             |
| ⌘.         | Stop the running chat             |
| ⌘J         | Jump to the latest message        |
| ⇧⌘M        | Choose a model                    |
| ⇧⌘O        | Choose a project in a new chat    |
| ⌘I         | Show or hide details              |
| ⇧⌘C        | Copy the chat as Markdown         |
| ⇧⌘A        | Archive the chat                  |
| ↵          | Send                              |
| ⇧↵         | New line                          |
| ⌘↵         | Queue a message for the next turn |
| ⌘Z         | Undo putting something away       |
| Esc        | Cancel editing a queued message   |

Each command is defined once, in `Boxes/Commands.swift`. The menu bar lists it and a key handler
runs it as the key goes down, so a shortcut works even in the moment before the menu bar has
caught up with a change in the app.

## What differs from the web app

- A chat, a review or an issue has no address of its own here. **Copy link** gives the web app's.
- The web app prints a document to make a PDF. This app writes the file itself.
- **What's new** shows the changelog this build was made with, read from
  `apps/web/src/changelog/entries`.
- Work starts from a repository's default branch. The web app's choice of another one, which
  **What's new** tells of, is not here yet.

## How it is put together

| Folder        | Holds                                                                   |
| ------------- | ----------------------------------------------------------------------- |
| `Boxes/API`   | The HTTP client, the event stream reader and the response types         |
| `Boxes/Logic` | Plain rules: events into a conversation, Markdown, files, diagrams      |
| `Boxes/State` | `AppModel` for the app, `ChatModel` for one open chat, a model per page |
| `Boxes/Theme` | Colours taken from the web app's themes, the Geist fonts, shared styles |
| `Boxes/Views` | The pages, with a folder each for larger ones, and the panel's tools    |

A file's first comment names the web file it follows. When that one changes, this one needs the
same change. `Boxes/Logic/Timeline.swift` and `Thread.swift` need it for every new event type.

To keep long chats smooth, events from the stream are gathered and applied once per frame, or less
often where that takes long. The conversation is rebuilt only when something in it changed, rows
that did not change are not redrawn, and parsed Markdown is cached.

The Geist fonts are bundled under the SIL Open Font License; see
`Boxes/Resources/Fonts/Geist-OFL.txt`.

## Checking a change

Debug builds can drive themselves, which is how the interface is checked from a script. Both
commands below need a server with a few chats. They use a separate settings store, so they do not
change the settings of the app you use.

```sh
# Press every shortcut, click through the controls and open the pages. Prints one line per check.
Boxes.app/Contents/MacOS/Boxes -selftest YES

# Only some parts of it: logic, shortcuts, keyboard, clicks, panel, pages, plans, composer.
# "logic" checks plain rules, such as how a diff is read, and needs no server.
Boxes.app/Contents/MacOS/Boxes -selftest shortcuts,panel

# Photograph the window and print the picture's path.
Boxes.app/Contents/MacOS/Boxes -snapshot new-chat -theme dark
Boxes.app/Contents/MacOS/Boxes -snapshot chat -snapshotChat <chat id> -snapshotPanel changes
```

`-snapshot` also takes `projects`, `reviews`, `reviews:<project>-<number>`, `jira`, `settings`,
`memory`, `skills`, `plugins` and `shared:<token>`. `-snapshotSample YES` fills Reviews and Jira
with made-up data. `-snapshotPanel` takes `changes`, `requests`, `side-chat`, `sub-agents`,
`document:<id>` or `skill:<name>`.

`-snapshotOverlay` opens a menu or dialog first, such as `palette`, `shortcuts`, `models`, `project`,
`share` or `changelog`. `Boxes/DebugSnapshot.swift` lists them all. `-snapshotCollapsed YES` hides
the sidebar as well, and `-snapshotSize 1300x900` sets the window's size.
`-snapshotClicks "530,26;r:120,310"` then clicks those points, counted from the window's top left
corner (`r:` for a right click), and `-snapshotKeys "down,right"` presses those keys, which is how
a menu is opened and moved through. `-snapshotPanelAfter 0.1` opens or closes the side panel and
takes the picture that many seconds into the slide.
