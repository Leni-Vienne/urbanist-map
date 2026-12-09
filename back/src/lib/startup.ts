import { generateThumbnail, getThumbnailFilename, localUploadPath } from "./storage";
import { readdir, mkdir } from "node:fs/promises";

// Generate missing thumbnails on server startup
// Thumbnails stay local until approval to prevent R2 cost abuse from spam uploads
// After approval, they migrate to R2 along with the main image for public CDN delivery
export async function generateMissingThumbnails(): Promise<void> {
  console.log("Checking for missing thumbnails...");

  try {
    await mkdir(localUploadPath("thumbnails"), { recursive: true });

    const files = await readdir(localUploadPath());

    const imageFiles = files.filter((file) => {
      const isImage = /\.(?:webp|png|jpg|jpeg)$/i.test(file);
      return isImage;
    });

    let generatedCount = 0;
    let skippedCount = 0;

    for (const imageFile of imageFiles) {
      const thumbnailPath = localUploadPath(getThumbnailFilename(imageFile));

      if (await Bun.file(thumbnailPath).exists()) {
        skippedCount += 1;
        continue;
      }

      // Generate thumbnail directly without re-saving main image
      try {
        const imageFileBlob = Bun.file(localUploadPath(imageFile));
        const buffer = await imageFileBlob.arrayBuffer();

        // Generate and save thumbnail using centralized function
        const thumbnailBuffer = await generateThumbnail(buffer);
        await Bun.write(thumbnailPath, thumbnailBuffer);

        console.log(`Generated thumbnail for ${imageFile}`);
        generatedCount += 1;
      } catch (error) {
        console.error(`Failed to generate thumbnail for ${imageFile}:`, error);
      }
    }

    console.log(
      `Thumbnail generation complete: ${generatedCount} generated, ${skippedCount} already existed`,
    );
  } catch (error) {
    console.error("Error during thumbnail generation:", error);
  }
}
