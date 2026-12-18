/**
 * The guided run (no subcommand): details, preview, and then either the
 * autopilot (the tool does the rest on its own) or send, forms and status
 * step by step, with a question before every step that sends or opens
 * anything.
 */

import { fullName, loadProfile } from "../profile.js"
import { autopilotCommand } from "./autopilot.js"
import { formsCommand } from "./forms.js"
import { previewCommand } from "./preview.js"
import { sendCommand } from "./send.js"
import { setupCommand } from "./setup.js"
import { statusCommand } from "./status.js"

/**
 * @param {import("./common.js").CommandContext} ctx
 */
export async function guidedCommand(ctx) {
  const { io } = ctx
  io.say("AI Data Removal")
  io.say("This asks B2B contact databases and data vendors to delete your personal data.")
  io.say("You send every request yourself, from your own mailbox and in your own name. Nothing goes through Blits.ai.")
  io.say("")

  io.say("Step 1 of 4: your details")
  let profile = loadProfile(ctx.files.profile)
  if (profile) {
    io.say(`Saved profile: ${fullName(profile)}, ${profile.emails.join(", ")}`)
    if (await io.confirm("Change your details?", false)) profile = await setupCommand(ctx)
  } else {
    profile = await setupCommand(ctx)
  }

  io.say("")
  io.say("Step 2 of 4: preview (nothing is sent)")
  await previewCommand(ctx)

  io.say("")
  io.say("Step 3 of 4: send")
  io.say("The tool can do everything from here on its own: send the mails, read the answers in your mailbox, answer standard")
  io.say("questions, open confirmation links and send the web forms it can, and go on in the background until every company answered.")
  if (await io.confirm("Let the tool do it all (autopilot)?", true)) {
    await autopilotCommand({ ...ctx, flags: { ...ctx.flags, install: true } })
    return
  }

  io.say("")
  io.say("Step by step, then.")
  if (await io.confirm("Go to sending now? You still confirm before anything goes out.", false)) await sendCommand(ctx)
  else io.say('Skipped. Run "ai-data-removal send" when you are ready.')

  io.say("")
  io.say("Step 4 of 4: the web forms")
  if (await io.confirm("Do the web forms now? Each opens in a browser window where you check and send it yourself.", false)) await formsCommand(ctx)
  else io.say('Skipped. Run "ai-data-removal forms" when you are ready.')

  io.say("")
  await statusCommand(ctx)
}
