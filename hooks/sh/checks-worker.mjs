// Runs the Stop checks off the main thread so dg-hook.mjs can give up after its time budget (a regex cannot be interrupted in-thread).
import { parentPort, workerData } from 'node:worker_threads'
import * as C from './checks.mjs'

parentPort.postMessage(C.runStopChecks(workerData.text, workerData.ctx))
