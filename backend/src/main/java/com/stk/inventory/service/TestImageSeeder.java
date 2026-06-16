package com.stk.inventory.service;

import com.stk.inventory.entity.Material;
import com.stk.inventory.repository.MaterialRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.CommandLineRunner;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import javax.imageio.ImageIO;
import java.awt.*;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.util.Base64;
import java.util.List;

@Slf4j
@Component
@RequiredArgsConstructor
public class TestImageSeeder implements CommandLineRunner {

    private final MaterialRepository materialRepository;
    private final ImageHashService imageHashService;

    private static final int[][] PALETTE = {
        {239, 68, 68}, {249, 115, 22}, {234, 179, 8},  {34, 197, 94},
        {6, 182, 212}, {59, 130, 246}, {168, 85, 247}, {236, 72, 153},
        {20, 184, 166}, {132, 204, 22}
    };

    @Override
    @Transactional
    public void run(String... args) {
        List<Material> materials = materialRepository.findAll();
        int seeded = 0;
        for (int i = 0; i < materials.size(); i++) {
            Material m = materials.get(i);
            if (m.getImageUrl() != null && !m.getImageUrl().isBlank()) continue;
            try {
                int[] rgb = PALETTE[i % PALETTE.length];
                String dataUrl = generateImage(rgb[0], rgb[1], rgb[2], i);
                m.setImageUrl(dataUrl);
                m.setImageHash(imageHashService.computePHash(dataUrl));
                materialRepository.save(m);
                seeded++;
            } catch (Exception e) {
                log.warn("Image seed failed for {}: {}", m.getMaterialCode(), e.getMessage());
            }
        }
        if (seeded > 0) log.info("Seeded test images for {} materials", seeded);
    }

    private String generateImage(int r, int g, int b, int idx) throws Exception {
        int size = 120;
        BufferedImage img = new BufferedImage(size, size, BufferedImage.TYPE_INT_RGB);
        Graphics2D g2 = img.createGraphics();
        g2.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);

        g2.setColor(new Color(r, g, b));
        g2.fillRect(0, 0, size, size);

        // Lighter shape overlay — different per 4-cycle so similar shapes have similar pHash
        g2.setColor(new Color(Math.min(255, r + 70), Math.min(255, g + 70), Math.min(255, b + 70)));
        int pad = 22;
        int inner = size - pad * 2;
        switch (idx % 4) {
            case 0 -> g2.fillOval(pad, pad, inner, inner);
            case 1 -> g2.fillRect(pad, pad, inner, inner);
            case 2 -> g2.fillPolygon(
                new int[]{size / 2, pad, size - pad},
                new int[]{pad, size - pad, size - pad}, 3);
            default -> g2.fillPolygon(
                new int[]{size / 2, size - pad, size / 2, pad},
                new int[]{pad, size / 2, size - pad, size / 2}, 4);
        }
        g2.dispose();

        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        ImageIO.write(img, "png", bos);
        return "data:image/png;base64," + Base64.getEncoder().encodeToString(bos.toByteArray());
    }
}
