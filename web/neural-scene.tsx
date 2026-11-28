import { useEffect, useRef } from 'react';
import * as THREE from 'three';

export default function NeuralScene({
  onUnavailable,
}: {
  onUnavailable: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: true,
        powerPreference: 'low-power',
      });
    } catch {
      onUnavailable();
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.6));
    renderer.setClearColor(0x071126, 0);
    element.append(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
    camera.position.z = 8.8;
    const globe = new THREE.Group();
    scene.add(globe);
    const coordinates: number[] = [];
    const vectors: THREE.Vector3[] = [];
    const count = window.innerWidth < 1100 ? 95 : 155;
    for (let index = 0; index < count; index++) {
      const y = 1 - (2 * index) / (count - 1);
      const radius = Math.sqrt(1 - y * y);
      const angle = index * Math.PI * (3 - Math.sqrt(5));
      const vector = new THREE.Vector3(
        Math.cos(angle) * radius,
        y,
        Math.sin(angle) * radius,
      ).multiplyScalar(2.12);
      vectors.push(vector);
      coordinates.push(vector.x, vector.y, vector.z);
    }
    const pointsGeometry = new THREE.BufferGeometry();
    pointsGeometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(coordinates, 3),
    );
    globe.add(
      new THREE.Points(
        pointsGeometry,
        new THREE.PointsMaterial({
          color: 0x78eaff,
          size: 0.055,
          transparent: true,
          opacity: 0.95,
        }),
      ),
    );
    const connections: number[] = [];
    vectors.forEach((point, index) => {
      for (let next = index + 1; next < vectors.length; next++) {
        if (point.distanceTo(vectors[next]) < 0.76)
          connections.push(...point.toArray(), ...vectors[next].toArray());
      }
    });
    const lines = new THREE.BufferGeometry();
    lines.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(connections, 3),
    );
    globe.add(
      new THREE.LineSegments(
        lines,
        new THREE.LineBasicMaterial({
          color: 0x188bff,
          transparent: true,
          opacity: 0.46,
        }),
      ),
    );
    globe.add(
      new THREE.Mesh(
        new THREE.IcosahedronGeometry(1.32, 1),
        new THREE.MeshBasicMaterial({
          color: 0x386fff,
          wireframe: true,
          transparent: true,
          opacity: 0.24,
        }),
      ),
    );
    const core = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.57, 0),
      new THREE.MeshPhongMaterial({
        color: 0x1856c3,
        emissive: 0x102c70,
        shininess: 110,
        flatShading: true,
      }),
    );
    globe.add(core);
    scene.add(new THREE.AmbientLight(0x416dbb, 2.2));
    const light = new THREE.DirectionalLight(0x72edff, 5);
    light.position.set(2, 3, 4);
    scene.add(light);
    for (const tilt of [0.5, -0.65]) {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(2.5, 0.008, 5, 120),
        new THREE.MeshBasicMaterial({
          color: 0x36d5ff,
          transparent: true,
          opacity: 0.25,
        }),
      );
      ring.rotation.x = Math.PI / 2 + tilt;
      ring.rotation.y = tilt;
      globe.add(ring);
    }
    const resize = new ResizeObserver(() => {
      const { width, height } = element.getBoundingClientRect();
      if (!width || !height) return;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    });
    resize.observe(element);
    let visible = true;
    const visibility = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
    });
    visibility.observe(element);
    const pointer = { x: 0, y: 0 };
    function move(event: PointerEvent) {
      const bounds = element!.getBoundingClientRect();
      pointer.x = (event.clientX - bounds.left) / bounds.width - 0.5;
      pointer.y = (event.clientY - bounds.top) / bounds.height - 0.5;
    }
    element.addEventListener('pointermove', move);
    let frame = 0;
    let previous = 0;
    function animate(now: number) {
      frame = requestAnimationFrame(animate);
      if (!visible || document.hidden || now - previous < 33) return;
      previous = now;
      globe.rotation.y = now * 0.000075 + pointer.x * 0.3;
      globe.rotation.x = pointer.y * 0.2;
      core.rotation.x = now * 0.0002;
      renderer.render(scene, camera);
    }
    frame = requestAnimationFrame(animate);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      visibility.disconnect();
      element.removeEventListener('pointermove', move);
      scene.traverse((object) => {
        const drawable = object as THREE.Mesh;
        drawable.geometry?.dispose();
        const materials = drawable.material
          ? Array.isArray(drawable.material)
            ? drawable.material
            : [drawable.material]
          : [];
        materials.forEach((material) => material.dispose());
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [onUnavailable]);
  return (
    <div
      className="neural-canvas"
      ref={host}
      data-scene="webgl"
      aria-hidden="true"
    />
  );
}
