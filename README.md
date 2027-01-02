# Shorts Queue

Batch gameplay clips from your browser to YouTube. The site uses static GitHub Pages hosting. Video files are read on your device and sent directly to Google during upload. Queue metadata and upload progress stay in your browser.

**Site:** [lyonzheng.github.io/shorts-queue](https://lyonzheng.github.io/shorts-queue/)

## Deploy

Create the public GitHub repository `lyonzheng/shorts-queue`. Push the reviewed source to `main`, then open **Settings → Pages**. Under **Build and deployment**, select **Deploy from a branch**, then **main** and **/ (root)**. Save and check the deployment under **Actions**. GitHub Pages serves this folder directly with no build step.

## Configure Google Cloud

See [GOOGLE-SETUP.txt](GOOGLE-SETUP.txt) for the public Client ID and project-specific Console links.

1. Open [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com?project=youtube-project-519219) for `youtube-project-519219` and select **Enable** if needed.
2. Open [Google Auth Platform](https://console.cloud.google.com/auth/overview?project=youtube-project-519219). Complete **Branding** and **Audience** if prompted. For an external app in testing, add the Google account that manages the channel under **Audience → Test users**.
3. Under **Data Access**, add `https://www.googleapis.com/auth/youtube.upload` for uploads and `https://www.googleapis.com/auth/youtube.readonly` to identify the signed-in YouTube channel.
4. Open [Clients](https://console.cloud.google.com/auth/clients?project=youtube-project-519219). Create or edit a **Web application** client. Add `https://lyonzheng.github.io` to **Authorized JavaScript origins**. Keep the repository path out of the origin. The browser token flow uses no redirect URI.
5. Enter the **Client ID** in Shorts Queue and select **Connect YouTube**. Allow both permissions and confirm the displayed channel. The client ID is saved in your browser after a successful connection. Keep any client secret or credentials download out of the project.
6. For an initial test, import **one** non-sensitive clip, pick the correct audience, keep **Private uploads** selected, and confirm the upload. Verify the video and its visibility in YouTube Studio before trying a scheduled or bulk upload.

## Queue and recovery

- Import a folder or select multiple files. Clips sort by filename in numeric order. Use **Apply to queue** to bulk edit unstarted clips, then review titles, audience, and release times.
- Check the clips you want to upload and open **Review batch**. Confirm the destination, titles, and Eastern release dates. The upload button sends the ready clips. Clips with issues stay in the queue with a reason.
- Browse and edit the saved queue offline after the app has cached successfully. Sign-in and uploading require internet. Opening the HTML directly from disk is unsupported.
- Keep the tab open while transferring files. **Pause after current request** stops at a request boundary. The confirmed batch retains its clip order, channel, and progress after a refresh or browser restart. Follow the prompts to reconnect or find the original folder and files through the same picker, then select **Resume batch**. File names, sizes, and modification timestamps identify saved entries. **Upload history** shows sent clips and their verification status. **Remove verified uploads** clears verified rows while keeping the records that prevent duplicates.
- Automatic folder scans report any previously removed uploaded rows they keep hidden. **Open saved folder** or **Choose folder** rescans the folder and restores those rows. Use **Restore to queue** to bring back an individual row.
- A connection, sign-in, or quota failure pauses the batch. A clip-specific error leaves later clips eligible to upload. The app checks the existing YouTube upload session before sending more bytes. If the session expires after the final chunk might have reached YouTube, or if a previously uploaded video becomes unavailable, check Studio before choosing **Prepare reupload**. Removing a row keeps the saved record for an unresolved final chunk.
- If a scheduled release passes before transfer finishes, check Studio and review the queue. Scheduled release slots use Eastern Time.
- Keep your browser site data intact while uploads are pending. An unexpired access token is kept in this browser profile so a reload can restore the connection. Resumable session links stay in local browser storage alongside the queue.

## Troubleshooting

- **Origin mismatch** — verify the client type is Web application and its authorized origin is exactly `https://lyonzheng.github.io`. Open the deployed HTTPS site.
- **Access blocked** — confirm you selected the intended Google account, it is listed as a test user if required, and its YouTube channel has upload access. OAuth consent restrictions are separate from YouTube API audits.
- **Quota exceeded** — Google currently documents 100 `videos.insert` calls per day and per minute per project by default. The channel also has a separate daily upload limit. Keep the queue and retry after the applicable limit resets.
- **Private or scheduled visibility differs from the request** — check the result in Studio. Current YouTube compliance documentation says unverified API projects can upload public or unlisted videos within default quota. Confirm actual scheduling behavior for this project with an approved test. Additional project quota requires an audit.
- **Interrupted upload cannot resume** — confirm the same channel and file, then retry. If the browser cannot read YouTube's session or progress headers, keep the entry and check the error before retrying.

[GitHub Pages source configuration](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site) · [Google browser OAuth](https://developers.google.com/identity/oauth2/web/guides/use-token-model) · [YouTube upload limits](https://developers.google.com/youtube/data/reference/rest/v3/videos/insert) · [YouTube quota and audits](https://developers.google.com/youtube/data/guides/quota_and_compliance_audits)

## YouTube dashboard

The Dashboard shows the latest upload, channel metrics, upcoming releases, upload progress, and recent comments. Choose **Settings** to connect your channel. **Upload** opens the existing batch queue. Refresh reloads channel data without changing the queue.

- **Queue** imports clips and previews release times before transferring them. New release slots use Eastern wall-clock time, including across daylight saving changes. Existing saved releases retain their exact timestamps. A skipped spring-forward slot needs a different time. An ambiguous fall-back slot uses its first occurrence.
- **Calendar** loads YouTube history when connected and shows releases using Eastern calendar dates. Tap a date to open video titles and available thumbnails, then tap a card to open video details. Local drafts link to the queue. Check individual releases or entire dates, or use **Select month**. Hold Shift while clicking a second checkbox or date to select the inclusive range in calendar order, including the last week. Item and whole-date checkboxes share the same range anchor. Normal clicks toggle individual selections. Open **Actions** to append title/description text or shift a scheduled release by calendar days, optionally setting a new Eastern release time. Only verified owned videos and unstarted local drafts can be edited; scheduling only applies to videos with an existing schedule. A local uploaded entry stays marked unverified until its status is read from YouTube.
- **Content** loads every page of the connected channel uploads playlist, including videos and Shorts published before installing the app. Search and visibility filters apply as pages load. Content and Calendar share selection. Check rows, hold Shift to select the intervening visible rows, or use **Select visible**. **Actions** opens the same bulk editor for titles, descriptions, and applicable schedule changes, with a preview and optional video editing permission. Each confirmed YouTube update consumes API quota; partial failures are reported. Video rows in Content and Top videos show YouTube thumbnails where available. Each video page shows its description, visibility, duration, and lifetime counters. Public and unlisted videos with embedding enabled can play on the page. For private or scheduled uploads, play the original file or open the video in YouTube Studio. On videos owned by the connected channel, **Edit video** lets you change the title, description, visibility, and an existing scheduled release after granting optional YouTube editing access (`https://www.googleapis.com/auth/youtube.force-ssl`).
- **Audience retention** on each video page uses the [YouTube Analytics retention report](https://developers.google.com/youtube/analytics/channel_reports#retention) for that video. It opens with **Last 28 days** and remembers the period in this browser. Move over the chart or use the **Video position** slider to inspect a segment. Playback totals include average percentage viewed, average view duration, watch time, and engaged views when available. The video must belong to the connected channel, and its connection must include YouTube Analytics access.
- **Analytics** loads automatically when opened. It starts with **Last 28 days** and remembers your **Period** and custom dates in this browser. Use **Load analytics** to apply changes without leaving the view. Analytics requires the [YouTube Analytics API](https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com?project=youtube-project-519219) and the optional `https://www.googleapis.com/auth/yt-analytics.readonly` scope. Select **Connect with YouTube Analytics access** before connecting. Reports may lag, and YouTube may omit unsupported report combinations or rows with insufficient data. CSV exports contain daily results.
- **Comments** reads recent channel comments or the comments on a supplied video ID or link. Use Studio for replies. Google disables reads for videos with comments turned off.

Channel data loads when requested and stays in memory. The calendar can display saved local dates offline. A browser-only app cannot refresh reports or continue transfers after its tab closes. Already accepted YouTube schedules run on YouTube.

## Upload order and reconnecting

Choose a sort option in **Upload order** to order all rows by filename or creation date. The queue uses the embedded media creation date when available and the file modification date otherwise. **Move up**, **Move down**, and **Reverse pending order** move pending clips. Reordering assigns scheduled release slots in queue order. Choose **Align release dates** to update dates in the current order. Future draft releases after the last known uploaded release use the batch spacing when there are no started scheduled uploads. Uploaded videos and dates already submitted with started uploads keep their existing schedules.

Use the queue checkboxes to move selected pending clips up or down together. **Delete selected** removes the checked entries, and **Delete all** clears the entire queue after confirmation. Deleting queue entries leaves your source files and uploaded YouTube videos in place. It discards saved progress for any started entries you delete.

After a successful connection, the dashboard remembers the selected channel. **Reconnect** shows the Google account picker unless you provide an optional Google account email in Settings. If that hint fails, select **Reconnect** again to open the picker. Use **Switch account** to connect to a different YouTube channel. Shorts Queue verifies the returned channel ID before reconnecting and stores the current access token in this browser profile for reuse until it expires. Reloading reuses an unexpired token and verifies the channel. Google requires a user action to obtain a fresh token after expiry and may show a consent prompt.

## Tab and device sync

Tabs on the same site in the same browser profile share the IndexedDB queue. Updates appear in other tabs as edits or upload progress are saved. The browser lock limits queue writes to one tab at a time. Each tab keeps its own file handles and Google access token.

For read-only previews across browsers or devices, enable the [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com?project=youtube-project-519219), then select **Share read-only queue progress across devices with Google Drive** in Settings and reconnect on each device with the same Google and YouTube account. This option requests `drive.appdata`, which lets Shorts Queue store its own app data. Open **Other devices** for snapshots, or use **Sync now** to publish this device's current queue and refresh the list.

Each device stores its own preview, so changes from another device do not overwrite the local queue. Only clip titles, release dates, sizes, and progress states are included. Original videos, file paths, OAuth tokens, and resumable upload URLs stay local. Remote previews cannot start or resume uploads. Use the device and tab that hold the selected files to run the batch.
