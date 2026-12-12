# Swarm Ops demo

This demo exercises Tabbeam Browser against a real local page. It is designed to show useful multi-agent browser work rather than a fake cursor animation.

## What it does

The task is to find the three largest refund orders, export the filtered result, and verify the visible rows. Four roles share the same Chrome tab:

- Planner opens the workbench and creates the task boundary.
- Researcher reads the page and locates controls.
- Executor performs the filter, search, and sort operations.
- Verifier exports the result and reads the final rows.

Each role uses a separate Tabbeam session and its own cursor identity. Write operations are serialized by the workflow. The final event includes the rows read back from the page.

## Run

Start Tabbeam first, then from this directory run:

```powershell
# TABBEAM_URL is optional. The default follows Tabbeam's 10088 daemon port.
$env:TABBEAM_BROWSER_API_TOKEN='your-local-token' # only when the daemon uses one
node server.mjs
```

Open `http://127.0.0.1:18990` in the Chrome profile with the Tabbeam extension loaded, then click **启动真实任务**. The server opens a second workbench tab and drives it through Tabbeam.

The demo does not touch external sites or real business data.
