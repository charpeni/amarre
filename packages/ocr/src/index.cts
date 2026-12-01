import { dirname } from "node:path";
import { createWorker, OEM } from "tesseract.js";

async function readFrames(files: string[]) {
  const trainedData = require.resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz");
  const worker = await createWorker("eng", OEM.LSTM_ONLY, {
    langPath: dirname(trainedData),
    cacheMethod: "none",
    // Tesseract rejects the recognition promise and then calls its error handler.
    // Its default handler also throws outside the promise and would kill the batch.
    errorHandler: () => {},
  });
  try {
    for (const [index, file] of files.entries()) {
      const lines: string[] = [];
      const result = await worker.recognize(file, {}, { blocks: true }).catch(() => null);
      if (!result) continue;
      const { data } = result;
      for (const block of data.blocks ?? []) {
        for (const paragraph of block.paragraphs) {
          for (const line of paragraph.lines) {
            if (line.confidence < 68) continue;
            const text = line.words
              .filter((word) => word.confidence >= 70)
              .map((word) => word.text)
              .join(" ");
            if (text.length >= 4) lines.push(text);
          }
        }
      }
      process.stdout.write(JSON.stringify({ index, lines }) + "\n");
    }
  } finally {
    await worker.terminate();
  }
}

readFrames(process.argv.slice(2)).catch(() => {
  process.exitCode = 1;
});
