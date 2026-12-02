// @vitest-environment node
import { describe, expect, it } from "vitest";
import { CURRENT_IMAGE_MODELS, imageModelsToTry } from "./paintpro-ai";

describe("modelli immagine OpenAI", () => {
  it("salta i modelli spenti da OpenAI e usa quelli attuali", () => {
    for (const retired of ["gpt-image-1", "gpt-image-1-mini", "gpt-image-1.5", "chatgpt-image-latest"]) {
      expect(imageModelsToTry(retired)).toEqual(CURRENT_IMAGE_MODELS);
    }
  });

  it("prova prima un modello attuale configurato, senza duplicati", () => {
    expect(imageModelsToTry("gpt-image-2.6-sunburst")).toEqual(["gpt-image-2.6-sunburst", "gpt-image-2.6-flare"]);
    expect(imageModelsToTry("")).toEqual(CURRENT_IMAGE_MODELS);
  });
});
