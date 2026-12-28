import SwiftUI

/// The server's address and a way in, on the sign-in page and in the settings: straight to the
/// company's identity provider or GitLab where the server has one, else a token (the server's
/// own, or a GitLab access token). After the web app's `pages/sign-in.tsx`, which knows its
/// server from its own address.
struct ConnectionForm: View {
  var submitTitle = "Continue"
  /// The server just answered that it wants a sign-in, so how is asked right away.
  var known = true
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette
  @State private var server = ""
  @State private var token = ""
  @State private var provider: SignInProvider?
  /// The address that was asked how it signs people in.
  @State private var asked: String?
  @State private var showsToken = false
  @State private var looking = false
  @State private var busy = false
  @State private var error: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if let error { NoteBox(error, destructive: true) }
      Field(label: "Server") {
        PlainTextBox(
          label: "Server", placeholder: AppModel.defaultServer, text: $server, mono: true,
          limit: 2000, readOnly: busy, clean: { $0.filter { !$0.isWhitespace } },
          onReturn: submit, onLeave: { Task { await look() } })
      }
      if looking {
        Spinner(size: 14)
          .foregroundStyle(palette.mutedForeground.color)
          .frame(maxWidth: .infinity, minHeight: 32)
          .accessibilityLabel("Checking how to sign in")
      } else if let provider {
        Button {
          Task { await signIn(with: provider) }
        } label: {
          HStack(spacing: 8) {
            if busy {
              Spinner(size: 14)
            } else if provider.kind == .gitlab {
              HostLogo(provider: "gitlab", size: 16)
            }
            Text(busy ? "Signing in…" : provider.title)
          }
          .frame(maxWidth: .infinity)
        }
        .buttonStyle(.app(.primary, height: 36))
        .disabled(busy)
        if showsToken {
          tokenForm
        } else {
          QuietLink(provider.kind == .oidc ? "Use an API token" : "Use an API or GitLab token") {
            showsToken = true
          }
            .font(.app(13, .medium))
            .frame(maxWidth: .infinity)
        }
      } else {
        tokenForm
        Text("A server on this Mac that uses local sign-in needs no token.")
          .font(.app(13))
          .foregroundStyle(palette.mutedForeground.color)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .onAppear {
      if server.isEmpty { server = model.serverURL }
      if known { Task { await look() } }
    }
    .onChange(of: server) {
      guard server != asked else { return }
      // Another server may sign people in another way.
      provider = nil
      asked = nil
      looking = false
    }
  }

  private var tokenForm: some View {
    VStack(alignment: .leading, spacing: 8) {
      TextBox(
        placeholder: provider?.kind == .oidc ? "API token" : "API token or GitLab access token",
        text: $token, secure: true,
        autofocus: showsToken, onSubmit: submit)
      Button(action: submit) {
        BusyLabel(submitTitle, busy: busy).frame(maxWidth: .infinity)
      }
      .buttonStyle(.app(.outline))
      .disabled(busy || server.isEmpty || (provider != nil && token.isEmpty))
    }
  }

  /// Asks the server how it signs people in, once for each address.
  private func look() async {
    let address = server
    guard asked != address, !busy, let url = AppModel.address(address) else { return }
    // In the settings the server in use is not asked: its person is signed in already.
    if !known && address == model.serverURL { return }
    asked = address
    looking = true
    let found = await AppModel.signInProvider(at: url)
    guard server == address else { return }
    provider = found
    looking = false
  }

  private func submit() {
    guard !busy else { return }
    busy = true
    error = nil
    Task {
      if token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
        let url = AppModel.address(server)
      {
        await enter(url)
      } else {
        error = await model.signIn(server: server, token: token)
        if error == nil { token = "" }
        busy = false
      }
    }
  }

  /// Without a token: a server on this Mac may let its person in. One that wants to know who
  /// this is may have a sign-in page to go to.
  private func enter(_ url: URL) async {
    do {
      try await model.use(token: nil, at: url)
      busy = false
    } catch let refusal as APIError where refusal.isUnauthorized {
      asked = server
      provider = await AppModel.signInProvider(at: url)
      looking = false
      busy = false
      if let provider {
        await signIn(with: provider)
      } else {
        error = "This server needs a token."
      }
    } catch {
      self.error = errorMessage(error)
      busy = false
    }
  }

  private func signIn(with provider: SignInProvider) async {
    guard !busy, let url = AppModel.address(server) else { return }
    busy = true
    error = nil
    do {
      _ = try await model.signIn(with: provider, at: url)
    } catch {
      self.error = errorMessage(error)
    }
    busy = false
  }
}

/// In place of the app until someone is signed in.
struct SignInView: View {
  /// Why the server could not be asked who this is.
  var message: String?
  @Environment(AppModel.self) private var model
  @Environment(\.palette) private var palette

  var body: some View {
    VStack(spacing: 24) {
      VStack(spacing: 16) {
        BrandMark(size: 36)
        Text("Boxes")
          .font(.app(20, .semibold))
          .tracking(-0.3)
          .foregroundStyle(palette.foreground.color)
      }
      if let message {
        NoteBox {
          Text(message)
          Spacer(minLength: 0)
          Button("Try again") { Task { await model.connect() } }
            .buttonStyle(.app(.outline, height: 28, fontSize: 13))
        }
      } else if model.hasToken {
        // The server no longer takes the token that was kept.
        NoteBox("Your sign-in has ended. Sign in again.")
      }
      ConnectionForm(known: message == nil)
    }
    .frame(width: 320)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(palette.background.color, ignoresSafeAreaEdges: [])
  }
}
