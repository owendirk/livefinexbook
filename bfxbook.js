/* USAGE:
npm install ws lodash async moment crc-32
mkdir -p logs
node bfx_book_recorder.js BTCUSD

This script:
- Connects to Bitfinex WS v2 book channel
- Maintains an in-memory orderbook
- On EVERY book update, writes a 25-level snapshot (bids/asks) to logs/ob_book_<PAIR>.ndjson
- Each line is a single JSON object (NDJSON) with:
    {
      ts,        // ISO timestamp
      pair,      // e.g. "BTCUSD"
      seq,       // Bitfinex sequence number
      bids: [[price, amount], ...], // up to 25 levels
      asks: [[price, amount], ...]
    }
*/

const WS = require('ws')
const _ = require('lodash')
const fs = require('fs')
const moment = require('moment')
const CRC = require('crc-32')

const pair = process.argv[2]

if (!pair) {
  console.error('Usage: node bfx_book_recorder.js BTCUSD')
  process.exit(1)
}

const conf = {
  wshost: 'wss://api.bitfinex.com/ws/2'
}

// ensure logs dir exists
const logsDir = __dirname + '/logs'
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true })
}

// NDJSON file for snapshots
const snapshotFile = `${logsDir}/ob_book_${pair}.ndjson`

const BOOK = {}

console.log('Starting book recorder for', pair, 'on', conf.wshost)

let connected = false
let connecting = false
let cli
let seq = null
let snapshotStream = null
const DEPTH = 25 // top N levels to record

function openSnapshotStream () {
  if (snapshotStream) return
  snapshotStream = fs.createWriteStream(snapshotFile, { flags: 'a' })
}

function closeSnapshotStream () {
  if (snapshotStream) {
    snapshotStream.end()
    snapshotStream = null
  }
}

function connect () {
  if (connecting || connected) return
  connecting = true

  cli = new WS(conf.wshost)

  cli.on('open', function open () {
    console.log('WS open')
    connecting = false
    connected = true

    // reset book
    BOOK.bids = {}
    BOOK.asks = {}
    BOOK.psnap = {}
    BOOK.mcnt = 0
    seq = null

    openSnapshotStream()

    // enable checksum & sequence (65536 + 131072)
    cli.send(JSON.stringify({ event: 'conf', flags: 65536 + 131072 }))

    // subscribe to book with length = 25
    cli.send(JSON.stringify({
      event: 'subscribe',
      channel: 'book',
      pair: pair,
      prec: 'P0',
      len: 25
    }))
  })

  cli.on('close', function () {
    console.log('WS close')
    connecting = false
    connected = false
    seq = null
    closeSnapshotStream()
  })

  cli.on('error', function (err) {
    console.error('WS error:', err.message || err)
  })

  cli.on('message', function (msg) {
    msg = JSON.parse(msg)

    // ignore non-data events
    if (msg.event) return

    // heartbeat
    if (msg[1] === 'hb') {
      seq = +msg[2]
      return
    }

    // checksum message
    if (msg[1] === 'cs') {
      seq = +msg[3]
      const checksum = msg[2]
      const csdata = []
      const bids_keys = BOOK.psnap['bids'] || []
      const asks_keys = BOOK.psnap['asks'] || []

      for (let i = 0; i < 25; i++) {
        if (bids_keys[i]) {
          const price = bids_keys[i]
          const pp = BOOK.bids[price]
          if (pp) {
            csdata.push(pp.price, pp.amount)
          }
        }
        if (asks_keys[i]) {
          const price = asks_keys[i]
          const pp = BOOK.asks[price]
          if (pp) {
            csdata.push(pp.price, -pp.amount)
          }
        }
      }

      const cs_str = csdata.join(':')
      const cs_calc = CRC.str(cs_str)

      if (cs_calc !== checksum) {
        console.error('CHECKSUM_FAILED', 'calc=', cs_calc, 'server=', checksum)
        process.exit(-1)
      }
      return
    }

    // from here on, it's a book snapshot or update
    if (BOOK.mcnt === 0) {
      // initial snapshot
      _.each(msg[1], function (pp) {
        pp = { price: pp[0], cnt: pp[1], amount: pp[2] }
        const side = pp.amount >= 0 ? 'bids' : 'asks'
        pp.amount = Math.abs(pp.amount)
        BOOK[side][pp.price] = pp
      })
    } else {
      // incremental update
      const cseq = +msg[2]
      let body = msg[1]

      if (!seq) {
        seq = cseq - 1
      }

      if (cseq - seq !== 1) {
        console.error('OUT OF SEQUENCE', 'prev=', seq, 'curr=', cseq)
        process.exit(1)
      }

      seq = cseq

      let pp = { price: body[0], cnt: body[1], amount: body[2] }

      if (!pp.cnt) {
        // delete level
        let found = true

        if (pp.amount > 0) {
          if (BOOK.bids[pp.price]) {
            delete BOOK.bids[pp.price]
          } else {
            found = false
          }
        } else if (pp.amount < 0) {
          if (BOOK.asks[pp.price]) {
            delete BOOK.asks[pp.price]
          } else {
            found = false
          }
        }

        if (!found) {
          // silently ignore delete fails; no need to log
        }
      } else {
        // update / insert level
        let side = pp.amount >= 0 ? 'bids' : 'asks'
        pp.amount = Math.abs(pp.amount)
        BOOK[side][pp.price] = pp
      }
    }

    // rebuild price snapshots
    _.each(['bids', 'asks'], function (side) {
      let sbook = BOOK[side]
      let bprices = Object.keys(sbook)

      let prices = bprices.sort(function (a, b) {
        if (side === 'bids') {
          return +a >= +b ? -1 : 1
        } else {
          return +a <= +b ? -1 : 1
        }
      })

      BOOK.psnap[side] = prices
    })

    BOOK.mcnt++

    // after each processed message, write a 25-level snapshot
    writeSnapshot()
  })
}

// periodically attempt reconnect
setInterval(function () {
  if (connected) return
  connect()
}, 3500)

function writeSnapshot () {
  if (!snapshotStream) return
  if (!BOOK.psnap.bids || !BOOK.psnap.asks) return

  const bidsPrices = BOOK.psnap.bids.slice(0, DEPTH)
  const asksPrices = BOOK.psnap.asks.slice(0, DEPTH)

  const bids = bidsPrices.map(p => {
    const pp = BOOK.bids[p]
    return pp ? [pp.price, pp.amount] : [Number(p), 0]
  })

  const asks = asksPrices.map(p => {
    const pp = BOOK.asks[p]
    return pp ? [pp.price, pp.amount] : [Number(p), 0]
  })

  const snapshot = {
    ts: moment.utc().toISOString(),
    pair: pair,
    seq: seq,
    bids: bids,
    asks: asks
  }

  snapshotStream.write(JSON.stringify(snapshot) + '\n')
}
