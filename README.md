# Ohio Senate Floor Feed

A phone-friendly web page that turns the Ohio Senate's live floor session, as streamed by The Ohio Channel, into a scrolling text transcript.

**Open it:** https://heathernblessing.github.io/senate-feed/
On iPhone or Android, open the link in your browser and choose **Add to Home Screen** to use it like an app.

## How it works

- Finds the Senate's live stream through The Ohio Channel's public channel information.
- Pulls the audio a few seconds at a time and sends it to a speech-to-text service (Deepgram) using the viewer's own API key, which stays on the viewer's device.
- Shows time-stamped text, links bill mentions (e.g. "Senate Bill 12") to legislature.ohio.gov, highlights watch words, and lets you search, copy, or save the day's transcript.

## Notes

- This is an **unofficial** working transcript. For anything you cite, use The Ohio Channel archive or the Senate Journal.
- Not affiliated with the Ohio Senate or The Ohio Channel.
