# Usage analytics

The web app can tell [FullStory](https://www.fullstory.com) which features people use. It is off, and loads nothing from FullStory, until the API has an organization ID.

```dotenv
AF_FULLSTORY_ORG_ID=<ORG_ID>
```

Restart the API after setting it. It works in both profiles and needs no new build of the web app. The CLI and the macOS client send nothing.

## What is sent

FullStory gets events with IDs, counts and fixed choices, the name of the page, and the person's internal user ID with whether they are an admin. It gets no names or email addresses from the app. To find out who a user ID is, look it up in the factory's database.

**The page is not captured.** `index.html` puts `fs-exclude` on the title and the body, because chats show private code. A replay therefore shows the events and no content, and automatic click reports are empty. Decide on that with whoever is responsible for the data before removing it.

FullStory's script also records the address of the page and technical details of the browser by itself. Addresses in the app hold only IDs and fixed words, with one exception: the link to a [shared chat](workspace-chat.md#share-a-chat) lets others read it. Capture stays off when one is opened, until the page is loaded again.

| Area     | Events                                                                                                                                                                                                                                                   |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chats    | `Chat Started`, `Message Sent`, `Queued Message Changed`, `Chat Stopped`, `Chat Renamed`, `Chat Archived`, `Chat Restored`, `Chat Deleted`, `Chat Repositories Changed`, `Chat Branch Changed`, `Chat Shared`, `Chat Sharing Stopped`, `Side Chat Asked` |
| Plans    | `Plan Accepted`, `Plan Rejected`                                                                                                                                                                                                                         |
| Changes  | `Publication Confirmed`, `Publication Stopped`, `Draft Changed`                                                                                                                                                                                          |
| Quality  | `Feedback Requested`, `Feedback Request Dismissed`, `Feedback Given`, `Feedback Removed`, `Action Failed` with the action and the error code                                                                                                             |
| Projects | `Project Created`, `Project Updated`, `Project Deleted`, `Suggestion Started`, `Suggestion Dismissed`                                                                                                                                                    |
| Reviews  | `Review Question Asked`, `Review Fix Started`, `Review Discussion Changed`                                                                                                                                                                               |
| Settings | `Memories Changed`, `Memories Cleared`, `Memory Assistant Asked`, `Memory Switched`, `Skill Created`, `Skill Updated`, `Skill Deleted`, `Plugin Connection Started`, `Plugin Disconnected`                                                               |
| Tools    | `Panel Viewed`, `Document Exported`, `Diagram Used` with the action, `Dictation Used`, `Dictation Failed`, `Command Run`, `Changelog Opened`, `Jira Board Changed`                                                                                       |

`Task Started` stands for the older way to start work through the same client. An action is recorded once it worked. What the agent does by itself, such as opening a merge request because a message asked for it, is not recorded: `Message Sent` with `asks_to_publish` only covers the buttons for it.

`Feedback Requested` means that a longer chat asked how it is going, and `Feedback Request Dismissed` that this was closed without an answer. The answer is a `Feedback Given` about the chat. `Diagram Used` says whether someone played a flow, folded or unfolded groups, or opened the code behind a part. Going through the steps by hand, moving and zooming are not recorded.

## Set up the account

Do this in FullStory before anyone else uses the deployment.

1. Turn on **Private by Default**, so that a mistake in the app does not send text.
2. Leave the capture of the browser console and of network requests off. Requests to the API name repositories and searches.
3. If the network or a `Content-Security-Policy` restricts the browser, allow the script from `edge.fullstory.com` and connections to it and to `rs.fullstory.com`. An organization in another region has its region in the ID and the hosts, such as `edge.eu1.fullstory.com`.
4. Start a chat, and check in FullStory that the session has the event `Chat Started`, that the replay shows no text, and that the user has only an ID.

If a browser blocks FullStory, the app works as before.

## Add an event

The [rules for new features](../apps/web/AGENTS.md#analytics) say where events go and what they may hold.
