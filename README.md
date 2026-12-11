<p align="center">
  <img src="apps/web/public/icon-512.png" width="104" alt="">
</p>

<h1 align="center">bida</h1>

<p align="center"><i>Split things. Mostly bills.</i></p>

<p align="center">bida (pronounced <i>"bee-dah"</i>) is an expense splitter app similar to Splitwise or Tricount. It's free and it works in the browser or as an app. Also, it lets you scan and split receipts by items. The name is Polish.</p>

<p align="center">
  Live at <a href="https://bida.bid"><b>bida.bid</b></a>
  <br>
  <sub>or try the <a href="https://bida.bid/demo">demo group</a> first</sub>
</p>


<details open>
<summary><h3>Gallery</h3></summary>
<table>
<tr>
<td width="33%"><img src="docs/media/ledger.png" alt=""></td>
<td width="33%"><img src="docs/media/balances.png" alt=""></td>
<td width="33%"><img src="docs/media/expense.png" alt=""></td>
</tr>
<tr>
<td width="33%"><img src="docs/media/scan.png" alt=""></td>
<td width="33%"><img src="docs/media/items.png" alt=""></td>
<td width="33%"><img src="docs/media/summary.png" alt=""></td>
</tr>
</table>
</details>

## Features

- **Split expenses.** As an expense splitter might. Multi-payer, uneven splits, debt simplification, etc.

- **No accounts.** Just click a group link to join. Helpful if you have Splitwise-resistant friends.

- **Receipt scanning and itemized split.** Split restaurant receipts by who had what.

- **Installable PWA.** Install bida on Android or iOS, directly from the browser, as a Progressive Web App.

- **Splitwise/Tricount import and export.** Bring groups in and out via CSV or Tricount link.

- **Works offline.** With some thought put into preventing merge conflicts.
   
- **Auditable edit history.** If you don't trust your friends.

- **End-to-end encrypted.** The server can't see your data. *See the disclaimer below!*

- **Also:** Notifications, dark mode, search in group...

### Might add

These features exist in other splitters. I might add them in the future.

- **Expense categories.** Annotating expenses as travel, food, etc.

- **Spending stats.** Tracking the amounts per person, per category etc.

- **Recurring payments.** E.g. for utility bills in a shared flat.

## Privacy

It's E2EE, but I am not a cybersecurity expert! I hope to eventually get a code audit from someone more qualified. For now, please treat bida as "probably private"... or check the code.

Receipt images and Tricount imports go through the server unencrypted, but are not stored.

## Vibe-coded... carefully

This is a personal project, almost entirely written with Claude Code, but I put love into it.
I'm a software engineer, and the UI/UX have been polished and debugged over hundreds of iterations.
It was a fun meta problem to keep the repo coherent and the iteration speed fast
as the app grew. Check [CLAUDE.md](CLAUDE.md) if you're curious about the setup.

## Hosting

The core functionality is hosted for free on Cloudflare,
and would need around 100k users to exceed the free plan's limits. 
The LLM-powered receipt scanning costs around 0.1 cent each and is funded by a tip jar.

## Feedback welcome (and needed)

Drop me a bug report or a PR!

## Self-hosting

[SELFHOSTING.md](SELFHOSTING.md)

## License

[MIT](LICENSE)
