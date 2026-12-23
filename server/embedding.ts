import { pipeline, env } from "@huggingface/transformers";
env.cacheDir = ".local/models";
let model: Promise<any> | undefined;
export async function embed(text: string) {
  model ??= pipeline("feature-extraction", "Xenova/multilingual-e5-small", {
    dtype: "q8",
  });
  const result = await (
    await model
  )(text.slice(0, 6000), { pooling: "mean", normalize: true });
  return "[" + Array.from(result.data).join(",") + "]";
}
