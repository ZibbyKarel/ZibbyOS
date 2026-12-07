"use client";

import { Container, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

export enum ModelViewerTestId {
  Root = "model-viewer",
  Unavailable = "model-viewer-unavailable",
}

export interface ModelViewerProps {
  url: string;
  /** `stl` or `3mf` — picks the loader. */
  format: "stl" | "3mf";
}

/**
 * A small interactive 3D view (three.js, loaded on demand): the model is centred, framed and
 * can be orbited / zoomed with the mouse. CAD models are Z-up, hence `camera.up`.
 */
export function ModelViewer({ url, format }: ModelViewerProps) {
  const t = useTranslations("runs.detail.artifact");
  const host = useRef<HTMLElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let stop = () => {};
    let cancelled = false;
    void (async () => {
      try {
        const THREE = await import("three");
        const { OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js");
        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        if (cancelled) return renderer.dispose();
        const w = el.clientWidth || 320;
        const h = el.clientHeight || 320;
        renderer.setPixelRatio(window.devicePixelRatio);
        renderer.setSize(w, h);
        el.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        scene.add(new THREE.HemisphereLight(0xffffff, 0x555566, 2.2));
        const sun = new THREE.DirectionalLight(0xffffff, 1.5);
        sun.position.set(1, -1, 2);
        scene.add(sun);
        const camera = new THREE.PerspectiveCamera(40, w / h, 0.1, 10000);
        camera.up.set(0, 0, 1);
        const controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;

        let object: import("three").Object3D;
        if (format === "stl") {
          const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
          // The model URL is an API route: send the instance cookie.
          const geometry = await new STLLoader().setWithCredentials(true).loadAsync(url);
          object = new THREE.Mesh(
            geometry,
            new THREE.MeshStandardMaterial({ color: 0xb8c4d6, roughness: 0.6 }),
          );
        } else {
          const { ThreeMFLoader } = await import("three/examples/jsm/loaders/3MFLoader.js");
          object = await new ThreeMFLoader().setWithCredentials(true).loadAsync(url);
        }
        scene.add(object);
        const box = new THREE.Box3().setFromObject(object);
        const center = box.getCenter(new THREE.Vector3());
        const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1e-3);
        controls.target.copy(center);
        camera.position.copy(center).add(new THREE.Vector3(1.4, -1.8, 1.1).multiplyScalar(radius));
        camera.far = radius * 100;
        camera.updateProjectionMatrix();

        renderer.setAnimationLoop(() => {
          controls.update();
          renderer.render(scene, camera);
        });
        stop = () => {
          renderer.setAnimationLoop(null);
          controls.dispose();
          renderer.dispose();
          renderer.domElement.remove();
        };
        if (cancelled) stop();
      } catch {
        // No WebGL or an unreadable file: a plain note instead of a blank box.
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      stop();
    };
  }, [url, format]);

  return (
    <Container
      data-testid={ModelViewerTestId.Root}
      height="320px"
      overflow="hidden"
      ref={host}
      width="100%"
    >
      {failed && (
        <Typography
          data-testid={ModelViewerTestId.Unavailable}
          size="sm"
          type="note"
          variant="tertiary"
        >
          {t("modelUnavailable")}
        </Typography>
      )}
    </Container>
  );
}
