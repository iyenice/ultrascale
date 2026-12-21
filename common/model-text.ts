/** Names and descriptions of the built-in models. */
export const MODEL_TEXT: Record<string, { name: string; description: string }> = {
  "ultrascale-standard-4x": { name: "Standard", description: "Best all-round choice for photos." },
  "ultrascale-lite-4x": { name: "Lite", description: "Much faster, with a small loss of detail." },
  "remacri-4x": { name: "Remacri", description: "Natural photos with added sharpness. No commercial use." },
  "ultramix-balanced-4x": { name: "Ultramix", description: "Natural photos, balanced sharpness and detail. No commercial use." },
  "ultrasharp-4x": { name: "Ultrasharp", description: "Natural photos with strong sharpening. No commercial use." },
  "digital-art-4x": { name: "Digital Art", description: "Illustration, anime and flat artwork." },
  "high-fidelity-4x": { name: "High Fidelity", description: "Realistic detail and smooth textures." },
};

export const modelName = (id: string) => MODEL_TEXT[id]?.name ?? id;
export const modelDescription = (id: string) => MODEL_TEXT[id]?.description ?? "";
