# Bitfinex Order Book Recorder

This setup runs a small Node.js script that connects to the Bitfinex WebSocket API, maintains a 25-level order book, and records **every update** as snapshots in an **NDJSON** file.

Each line is a single JSON object with:

```json
{
  "ts": "2025-11-22T12:34:56.789Z",
  "pair": "tBTCUSD",
  "seq": 123456789,
  "bids": [[price, amount], ... up to 25],
  "asks": [[price, amount], ... up to 25]
}
```

You can later read this easily in Python (or anything else) for order book analysis.

---

## 1. Requirements

- Node.js + npm (installed on your system)
- Linux or WSL shell (for `tail` and `watch`)
- This project directory, e.g.:

```bash
/mnt/c/Users/blues/documents/moi_data/bfx_ob
```

---

## 2. Install dependencies

From inside your project folder:

```bash
cd /mnt/c/Users/blues/documents/moi_data/bfx_ob

# Initialize a Node project (only needed once)
npm init -y

# Install required packages
npm install ws lodash async moment crc-32

# Make sure logs directory exists
mkdir -p logs
```

These packages are used for:

- `ws` – WebSocket client
- `lodash` – small utilities
- `async` – async helpers (used in original Bitfinex example)
- `moment` – timestamps
- `crc-32` – checksum verification for the order book
- original bitfinex example https://gist.github.com/prdn/b8c067c758aab7fa3bf715101086b47c
---

## 3. Running the recorder

Assuming your script is named `bfxob.js`:

```bash
cd /mnt/c/Users/blues/documents/moi_data/bfx_ob

node bfxob.js tBTCUSD
```

You should see something like:

```text
Starting book recorder for tBTCUSD on wss://api.bitfinex.com/ws/2
WS open
```

While it runs, it will write snapshots to:

```bash
logs/ob_book_tBTCUSD.ndjson
```

---

## 4. Why JavaScript / Node.js?

- Bitfinex’s official examples are in **Node.js**, so we can reuse their logic.
- Node’s event loop is a good fit for long-lived WebSocket streams.
- Same script can run on:
  - Your main PC
  - A Raspberry Pi
  - Any Linux/WSL box with Node installed

No extra frameworks needed — just a single JS file and a few npm packages.

---

## 5. Why NDJSON (newline-delimited JSON)?

We record one **snapshot per line** as JSON:

- Easy to **append** as the feed runs (no need to manage giant arrays).
- Easy to process later:
  - Read line-by-line in Python, Node, etc.
  - Stream through big files without loading everything into memory.
- Still human-readable and self-describing.

You can always convert NDJSON → CSV later if needed.

---

## 6. Checking that it’s recording

From a second terminal, in the same folder:

### Show the latest lines

```bash
tail -n 5 logs/ob_book_tBTCUSD.ndjson
```

You should see recent JSON snapshots.

### Watch line count grow over time

```bash
watch -n 2 "wc -l logs/ob_book_tBTCUSD.ndjson"
```

- `wc -l` shows how many lines (snapshots) are in the file.
- `watch -n 2` runs it every 2 seconds so you can see it increasing.

If the line count is going up and `tail` shows fresh JSON, your recorder is working.

---

## 7. Stopping the recorder

In the terminal where `node bfxob.js` is running, press:

```text
Ctrl + C
```

This will stop the recorder cleanly. You can start it again anytime with the same `node` command.
