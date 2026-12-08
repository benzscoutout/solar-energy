import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.164.1/build/three.module.js';

export class Solar3DScene {
  constructor(container) {
    this.container = container;
    this.state = {
      pvKw: 0,
      pv1Kw: 0,
      pv2Kw: 0,
      loadKw: 0,
      gridKw: 0, // + import, - export
      evKw: 0,
      acKw: 0,
      cloudiness: 0, // 0 = sunny, 1 = heavy clouds
      theme: 'light'
    };

    this.isDragging = false;
    this.pointerStart = { x: 0, y: 0 };
    this.targetRotY = 0;
    this.currentRotY = 0;
    this.targetRotX = 0;
    this.currentRotX = 0;

    this.initRenderer();
    this.initScene();
    this.initLights();
    this.buildDiorama();
    this.buildEnergyFlows();
    this.bindEvents();
    this.clock = new THREE.Clock();
    this.animate();
  }

  initRenderer() {
    const w = this.container.clientWidth || 860;
    const h = this.container.clientHeight || 420;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.container.innerHTML = '';
    this.container.appendChild(this.renderer.domElement);

    const aspect = w / h;
    const frustum = 5.9;
    this.camera = new THREE.OrthographicCamera(
      (-frustum * aspect) / 2,
      (frustum * aspect) / 2,
      frustum / 2,
      -frustum / 2,
      0.1,
      100
    );
    this.camera.position.set(8.5, 7.2, 10.5);
    this.camera.lookAt(0, 0.35, 0);
  }

  initScene() {
    this.scene = new THREE.Scene();
    this.root = new THREE.Group();
    this.scene.add(this.root);
  }

  initLights() {
    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.85);
    this.scene.add(this.ambientLight);

    this.hemiLight = new THREE.HemisphereLight(0xfffbeb, 0xcbd5e1, 0.55);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff4d6, 1.35);
    this.sunLight.position.set(4.5, 9.5, 5.5);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.width = 1024;
    this.sunLight.shadow.mapSize.height = 1024;
    this.sunLight.shadow.camera.near = 1;
    this.sunLight.shadow.camera.far = 26;
    const d = 6.5;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.scene.add(this.sunLight);

    this.rimLight = new THREE.DirectionalLight(0xbae6fd, 0.45);
    this.rimLight.position.set(-7, 4, -5);
    this.scene.add(this.rimLight);
  }

  createRoundedRectShape(w, h, r) {
    const s = new THREE.Shape();
    const x = -w / 2;
    const y = -h / 2;
    s.moveTo(x + r, y);
    s.lineTo(x + w - r, y);
    s.quadraticCurveTo(x + w, y, x + w, y + r);
    s.lineTo(x + w, y + h - r);
    s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    s.lineTo(x + r, y + h);
    s.quadraticCurveTo(x, y + h, x, y + h - r);
    s.lineTo(x, y + r);
    s.quadraticCurveTo(x, y, x + r, y);
    return s;
  }

  buildDiorama() {
    // 1. Floating Minimalist Diorama Base Slab
    const baseShape = this.createRoundedRectShape(8.8, 3.9, 0.55);
    const baseGeo = new THREE.ExtrudeGeometry(baseShape, {
      depth: 0.24,
      bevelEnabled: true,
      bevelSegments: 4,
      steps: 1,
      bevelSize: 0.08,
      bevelThickness: 0.08
    });
    baseGeo.rotateX(Math.PI / 2);

    this.baseMat = new THREE.MeshStandardMaterial({
      color: 0xf1f5f9,
      roughness: 0.85,
      metalness: 0.02
    });
    const baseMesh = new THREE.Mesh(baseGeo, this.baseMat);
    baseMesh.position.y = -0.05;
    baseMesh.receiveShadow = true;
    this.root.add(baseMesh);

    // Subtle soft grass & driveway pads on top of base
    const padMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.9 });
    const driveway = new THREE.Mesh(new THREE.BoxGeometry(2.55, 0.04, 2.5), padMat);
    driveway.position.set(-2.55, 0.04, 0.15);
    driveway.receiveShadow = true;
    this.root.add(driveway);

    // 2. Center 3D Modern Architectural House
    this.buildHouse();

    // 3. Left: 3D Electric Car (EV) + Chint EV Charger Wallbox
    this.buildEvAndCharger();

    // 4. Right: 3D Utility Grid Transmission Pylon
    this.buildGridTower();

    // 5. House Side: 3D Carrier AC Condenser Unit
    this.buildAcUnit();

    // 6. Top: 3D Radiant Sun & Dynamic Clouds
    this.buildSun();
    this.buildClouds();
  }

  buildHouse() {
    const house = new THREE.Group();
    house.position.set(0.15, 0.04, -0.1);

    // Main white architectural volume
    this.wallMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.55,
      metalness: 0.04
    });
    const body = new THREE.Mesh(new THREE.BoxGeometry(2.15, 1.25, 1.75), this.wallMat);
    body.position.y = 0.625;
    body.castShadow = true;
    body.receiveShadow = true;
    house.add(body);

    // Modern concrete plinth
    const plinth = new THREE.Mesh(
      new THREE.BoxGeometry(2.28, 0.12, 1.88),
      new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.8 })
    );
    plinth.position.y = 0.06;
    plinth.receiveShadow = true;
    house.add(plinth);

    // Pitched Roof (triangular prism)
    const roofShape = new THREE.Shape();
    roofShape.moveTo(-1.26, 0);
    roofShape.lineTo(0, 0.86);
    roofShape.lineTo(1.26, 0);
    roofShape.closePath();

    const roofGeo = new THREE.ExtrudeGeometry(roofShape, {
      depth: 1.94,
      bevelEnabled: true,
      bevelSize: 0.03,
      bevelThickness: 0.03,
      bevelSegments: 2
    });
    roofGeo.translate(0, 0, -0.97);

    const roofMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.6,
      metalness: 0.12
    });
    const roof = new THREE.Mesh(roofGeo, roofMat);
    roof.position.y = 1.24;
    roof.castShadow = true;
    roof.receiveShadow = true;
    house.add(roof);

    // 3D Solar Array 1: East Roof Slope (ฝั่งขวา 5 แผง - PV1)
    const roofAngle = Math.atan2(0.86, 1.26);
    const panelFrameMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.6, roughness: 0.3 });

    this.eastPanelMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.12,
      roughness: 0.18,
      metalness: 0.45
    });

    const eastGroup = new THREE.Group();
    eastGroup.position.set(0.6, 1.69, 0);
    eastGroup.rotation.z = -roofAngle;

    const eastBase = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.04, 1.62), panelFrameMat);
    eastBase.castShadow = true;
    eastGroup.add(eastBase);

    // 5 individual panels along Z axis
    for (let i = 0; i < 5; i++) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.055, 0.27), this.eastPanelMat);
      p.position.set(0, 0.012, -0.62 + i * 0.31);
      eastGroup.add(p);
    }
    house.add(eastGroup);

    // 3D Solar Array 2: South / Front Roof Slope (หน้าบ้าน ทิศใต้ 7 แผง - PV2)
    this.southPanelMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.15,
      roughness: 0.18,
      metalness: 0.45
    });

    const southGroup = new THREE.Group();
    southGroup.position.set(-0.02, 1.38, 0.96);
    southGroup.rotation.x = 0.46; // Tilted toward South (+z)

    const southFrame = new THREE.Mesh(new THREE.BoxGeometry(1.92, 0.04, 0.56), panelFrameMat);
    southFrame.castShadow = true;
    southGroup.add(southFrame);

    // 7 individual panels side-by-side along X axis
    for (let i = 0; i < 7; i++) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.23, 0.055, 0.48), this.southPanelMat);
      p.position.set(-0.78 + i * 0.26, 0.012, 0);
      southGroup.add(p);
    }
    house.add(southGroup);

    // Minimalist Wooden Front Door
    const door = new THREE.Mesh(
      new THREE.BoxGeometry(0.36, 0.64, 0.06),
      new THREE.MeshStandardMaterial({ color: 0xb45309, roughness: 0.7 })
    );
    door.position.set(0, 0.42, 0.87);
    house.add(door);

    // Glowing 3D Windows (glow dynamically with load)
    this.windowMat = new THREE.MeshStandardMaterial({
      color: 0xbae6fd,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.55,
      roughness: 0.15,
      metalness: 0.2
    });
    const winFrameMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5 });

    const addWindow = (x, y, z, w = 0.42, h = 0.38) => {
      const g = new THREE.Group();
      const frame = new THREE.Mesh(new THREE.BoxGeometry(w + 0.06, h + 0.06, 0.05), winFrameMat);
      const glass = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.065), this.windowMat);
      g.add(frame, glass);
      g.position.set(x, y, z);
      house.add(g);
    };

    addWindow(-0.62, 0.68, 0.87);
    addWindow(0.62, 0.68, 0.87);

    // Side window
    const sideGlass = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.4, 0.7), this.windowMat);
    sideGlass.position.set(1.07, 0.68, 0);
    house.add(sideGlass);

    // Minimalist Stylized Tree accent beside house
    const tree = new THREE.Group();
    tree.position.set(1.48, 0, -0.58);
    const trunk = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.07, 0.35, 8),
      new THREE.MeshStandardMaterial({ color: 0x92400e, roughness: 0.9 })
    );
    trunk.position.y = 0.175;
    const crown = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 16, 16),
      new THREE.MeshStandardMaterial({ color: 0x34d399, roughness: 0.75 })
    );
    crown.position.y = 0.55;
    crown.castShadow = true;
    tree.add(trunk, crown);
    house.add(tree);

    this.houseGroup = house;
    this.root.add(house);
  }

  buildEvAndCharger() {
    const evZone = new THREE.Group();
    evZone.position.set(-2.65, 0.06, 0.15);

    // ---- 3D Sleek Minimal Electric Car ----
    const car = new THREE.Group();
    car.position.set(-0.1, 0, 0.18);
    car.rotation.y = 0.22;

    const carBodyMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.22,
      metalness: 0.35
    });
    const cabinGlassMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.12,
      metalness: 0.65
    });
    const wheelMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.7 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.7, roughness: 0.3 });

    // Lower chassis
    const lowerBody = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.36, 0.82), carBodyMat);
    lowerBody.position.y = 0.32;
    lowerBody.castShadow = true;
    lowerBody.receiveShadow = true;
    car.add(lowerBody);

    // Rounded aerodynamic upper cabin
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.28, 0.72), cabinGlassMat);
    cabin.position.set(-0.08, 0.6, 0);
    cabin.castShadow = true;
    car.add(cabin);

    // Sleek roof cap
    const roofCap = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.05, 0.68), carBodyMat);
    roofCap.position.set(-0.08, 0.75, 0);
    car.add(roofCap);

    // Glowing LED Headlight strip (front +x)
    this.evHeadlightMat = new THREE.MeshStandardMaterial({
      color: 0xe0f2fe,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.9
    });
    const headlight = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.07, 0.68), this.evHeadlightMat);
    headlight.position.set(0.81, 0.36, 0);
    car.add(headlight);

    // Glowing LED Taillight bar (back -x)
    const taillight = new THREE.Mesh(
      new THREE.BoxGeometry(0.04, 0.055, 0.66),
      new THREE.MeshStandardMaterial({ color: 0xfca5a5, emissive: 0xef4444, emissiveIntensity: 0.75 })
    );
    taillight.position.set(-0.81, 0.38, 0);
    car.add(taillight);

    // 4 Wheels
    const wheelGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.12, 16);
    wheelGeo.rotateX(Math.PI / 2);
    const wheelPositions = [
      [0.48, 0.16, 0.4],
      [0.48, 0.16, -0.4],
      [-0.48, 0.16, 0.4],
      [-0.48, 0.16, -0.4]
    ];
    wheelPositions.forEach(([x, y, z]) => {
      const wheel = new THREE.Mesh(wheelGeo, wheelMat);
      wheel.position.set(x, y, z);
      wheel.castShadow = true;
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.13, 12).rotateX(Math.PI / 2), rimMat);
      wheel.add(rim);
      car.add(wheel);
    });

    this.evCar = car;
    evZone.add(car);

    // ---- 3D Chint EV Charger Pedestal ----
    const charger = new THREE.Group();
    charger.position.set(0.86, 0, -0.62);

    const stand = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, 0.92, 0.18),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, metalness: 0.1 })
    );
    stand.position.y = 0.46;
    stand.castShadow = true;
    charger.add(stand);

    // Dark screen face on Chint wallbox
    const screen = new THREE.Mesh(
      new THREE.BoxGeometry(0.18, 0.38, 0.03),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.2 })
    );
    screen.position.set(0, 0.62, 0.09);
    charger.add(screen);

    // Glowing Chint EV LED status ring
    this.evLedMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      emissive: 0x14b8a6,
      emissiveIntensity: 0.25
    });
    const ledBar = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.04, 0.04), this.evLedMat);
    ledBar.position.set(0, 0.72, 0.095);
    charger.add(ledBar);

    // Subtle charging cable curve from Chint Charger to EV port
    const cableCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.86, 0.48, -0.52),
      new THREE.Vector3(0.74, 0.2, -0.22),
      new THREE.Vector3(0.42, 0.34, 0.02)
    ]);
    const cableMesh = new THREE.Mesh(
      new THREE.TubeGeometry(cableCurve, 18, 0.022, 8, false),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.6 })
    );
    evZone.add(cableMesh);

    // Soft glowing halo under car when charging
    this.evAuraMat = new THREE.MeshBasicMaterial({
      color: 0x14b8a6,
      transparent: true,
      opacity: 0.0,
      side: THREE.DoubleSide
    });
    const evAura = new THREE.Mesh(new THREE.RingGeometry(0.65, 1.05, 32), this.evAuraMat);
    evAura.rotation.x = -Math.PI / 2;
    evAura.position.set(-0.1, 0.02, 0.18);
    evZone.add(evAura);

    evZone.add(charger);
    this.root.add(evZone);
  }

  buildGridTower() {
    const tower = new THREE.Group();
    tower.position.set(3.05, 0.04, -0.15);

    const metalMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      roughness: 0.42,
      metalness: 0.65
    });

    // 4 Tapered corner legs
    const legPairs = [
      [-0.36, -0.36, -0.1, -0.1],
      [0.36, -0.36, 0.1, -0.1],
      [-0.36, 0.36, -0.1, 0.1],
      [0.36, 0.36, 0.1, 0.1]
    ];
    const h = 2.35;
    legPairs.forEach(([x1, z1, x2, z2]) => {
      const start = new THREE.Vector3(x1, 0, z1);
      const end = new THREE.Vector3(x2, h, z2);
      const dist = start.distanceTo(end);
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.04, dist, 6), metalMat);
      leg.position.copy(start).add(end).multiplyScalar(0.5);
      leg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), end.clone().sub(start).normalize());
      leg.castShadow = true;
      tower.add(leg);
    });

    // Horizontal braces
    [0.65, 1.3, 1.88].forEach((y, idx) => {
      const size = 0.64 - idx * 0.16;
      const ring = new THREE.Mesh(new THREE.BoxGeometry(size, 0.035, size), metalMat);
      ring.position.y = y;
      tower.add(ring);
    });

    // 2 Cross-arms with insulators
    const arm1 = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.05, 0.07), metalMat);
    arm1.position.y = 1.92;
    arm1.castShadow = true;
    tower.add(arm1);

    const arm2 = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.045, 0.06), metalMat);
    arm2.position.y = 1.45;
    tower.add(arm2);

    const insMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.3, metalness: 0.2 });
    [-0.64, 0.64].forEach((x) => {
      const ins = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.14, 8), insMat);
      ins.position.set(x, 1.84, 0);
      tower.add(ins);
    });

    // Top status beacon sphere
    this.gridBeaconMat = new THREE.MeshStandardMaterial({
      color: 0x6366f1,
      emissive: 0x6366f1,
      emissiveIntensity: 1.2
    });
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 16), this.gridBeaconMat);
    beacon.position.y = h + 0.12;
    tower.add(beacon);

    this.root.add(tower);
  }

  buildAcUnit() {
    const ac = new THREE.Group();
    ac.position.set(1.42, 0.08, 0.72);

    // Concrete mini pad
    const pad = new THREE.Mesh(
      new THREE.BoxGeometry(0.76, 0.06, 0.44),
      new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.85 })
    );
    pad.position.y = 0.03;
    pad.receiveShadow = true;
    ac.add(pad);

    // Sleek white outdoor condenser cabinet
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(0.66, 0.5, 0.32),
      new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.35, metalness: 0.08 })
    );
    body.position.y = 0.31;
    body.castShadow = true;
    body.receiveShadow = true;
    ac.add(body);

    // Top dark trim
    const topCap = new THREE.Mesh(
      new THREE.BoxGeometry(0.68, 0.04, 0.34),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5 })
    );
    topCap.position.y = 0.57;
    ac.add(topCap);

    // Circular fan grille recess
    const grilleRing = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.18, 0.03, 24).rotateX(Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4 })
    );
    grilleRing.position.set(-0.1, 0.32, 0.155);
    ac.add(grilleRing);

    // Spinning 3D fan blades inside grille
    this.acFan = new THREE.Group();
    this.acFan.position.set(-0.1, 0.32, 0.172);
    const bladeMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.3, metalness: 0.4 });
    for (let i = 0; i < 3; i++) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.055, 0.012), bladeMat);
      blade.rotation.z = (i * Math.PI) / 3;
      this.acFan.add(blade);
    }
    ac.add(this.acFan);

    // Carrier LED status indicator
    this.acLedMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.4
    });
    const led = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.035, 0.02), this.acLedMat);
    led.position.set(0.19, 0.45, 0.16);
    ac.add(led);

    // Subtle refrigerant pipe connecting AC to house wall
    const pipeCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.25, 0.28, -0.14),
      new THREE.Vector3(0.15, 0.28, -0.45),
      new THREE.Vector3(-0.22, 0.32, -0.58)
    ]);
    const pipe = new THREE.Mesh(
      new THREE.TubeGeometry(pipeCurve, 12, 0.02, 8, false),
      new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.5 })
    );
    ac.add(pipe);

    this.root.add(ac);
  }

  buildSun() {
    this.sunGroup = new THREE.Group();
    this.sunGroup.position.set(0.55, 3.05, -0.35);

    this.sunCoreMat = new THREE.MeshStandardMaterial({
      color: 0xfbbf24,
      emissive: 0xf59e0b,
      emissiveIntensity: 1.15,
      roughness: 0.2
    });
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.34, 24, 24), this.sunCoreMat);
    this.sunGroup.add(core);

    this.sunRingMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.35,
      side: THREE.DoubleSide
    });
    this.sunRing = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.54, 32), this.sunRingMat);
    this.sunGroup.add(this.sunRing);

    this.root.add(this.sunGroup);
  }

  buildClouds() {
    this.cloudsGroup = new THREE.Group();
    this.cloudMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.9,
      transparent: true,
      opacity: 0.18
    });

    const makeCloud = (x, y, z, scale) => {
      const c = new THREE.Group();
      const puffs = [
        [0, 0, 0, 0.32],
        [-0.28, -0.05, 0.04, 0.24],
        [0.28, -0.04, -0.03, 0.25],
        [0.1, 0.14, 0.02, 0.22]
      ];
      puffs.forEach(([px, py, pz, r]) => {
        const m = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 14), this.cloudMat);
        m.position.set(px, py, pz);
        m.castShadow = true;
        c.add(m);
      });
      c.position.set(x, y, z);
      c.scale.setScalar(scale);
      c.userData = { baseX: x, speed: 0.18 + Math.random() * 0.14, phase: Math.random() * 10 };
      return c;
    };

    this.clouds = [
      makeCloud(-1.2, 2.75, 0.45, 1.05),
      makeCloud(0.4, 2.85, 0.15, 1.2),
      makeCloud(1.8, 2.65, 0.65, 0.9)
    ];
    this.clouds.forEach((c) => this.cloudsGroup.add(c));
    this.root.add(this.cloudsGroup);
  }

  createFlowLine(points, colorHex) {
    const curve = new THREE.CatmullRomCurve3(points);
    const trackGeo = new THREE.TubeGeometry(curve, 32, 0.022, 8, false);
    const trackMat = new THREE.MeshBasicMaterial({
      color: 0xcbd5e1,
      transparent: true,
      opacity: 0.45
    });
    const track = new THREE.Mesh(trackGeo, trackMat);
    this.root.add(track);

    // 4 glowing 3D energy orbs traveling along the curve
    const orbs = [];
    const orbGeo = new THREE.SphereGeometry(0.075, 14, 14);
    const orbMat = new THREE.MeshBasicMaterial({ color: colorHex });
    for (let i = 0; i < 4; i++) {
      const orb = new THREE.Mesh(orbGeo, orbMat);
      orb.visible = false;
      this.root.add(orb);
      orbs.push({ mesh: orb, offset: i / 4 });
    }

    return { curve, trackMat, orbMat, orbs, active: false, direction: 1, speed: 0.35 };
  }

  buildEnergyFlows() {
    // Solar PV1 (East 5 panels) -> House
    this.flowSolarEast = this.createFlowLine(
      [
        new THREE.Vector3(0.75, 1.72, 0.0),
        new THREE.Vector3(0.72, 1.4, 0.05),
        new THREE.Vector3(0.62, 1.05, 0.08)
      ],
      0xf59e0b
    );

    // Solar PV2 (South 7 panels) -> House
    this.flowSolarSouth = this.createFlowLine(
      [
        new THREE.Vector3(0.13, 1.42, 0.86),
        new THREE.Vector3(0.13, 1.15, 0.72),
        new THREE.Vector3(0.13, 0.88, 0.55)
      ],
      0xfbbf24
    );

    // Grid <-> House
    this.flowGridHouse = this.createFlowLine(
      [
        new THREE.Vector3(2.95, 1.45, -0.1),
        new THREE.Vector3(2.05, 1.12, -0.05),
        new THREE.Vector3(1.22, 0.85, -0.05)
      ],
      0x6366f1
    );

    // House -> Chint EV Charger
    this.flowHouseEv = this.createFlowLine(
      [
        new THREE.Vector3(-0.92, 0.65, -0.15),
        new THREE.Vector3(-1.38, 0.72, -0.35),
        new THREE.Vector3(-1.79, 0.68, -0.45)
      ],
      0x14b8a6
    );

    // House -> Carrier AC Unit
    this.flowHouseAc = this.createFlowLine(
      [
        new THREE.Vector3(0.95, 0.55, 0.45),
        new THREE.Vector3(1.2, 0.48, 0.58),
        new THREE.Vector3(1.42, 0.42, 0.72)
      ],
      0x0ea5e9
    );
  }

  getSunArcPosition() {
    // Realistic Bangkok sun arc: 06:00 (East +x) -> 12:15 (Overhead + South +z) -> 18:15 (West -x)
    const now = new Date();
    const hour = now.getHours() + now.getMinutes() / 60;
    const isDay = hour >= 5.8 && hour <= 18.4;
    if (!isDay) {
      return { x: -2.6, y: 2.5, z: -0.6, isDay: false, progress: 1 };
    }
    const progress = Math.max(0, Math.min(1, (hour - 5.8) / (18.4 - 5.8)));
    const angle = progress * Math.PI; // 0 (East) -> PI (West)
    const x = Math.cos(angle) * 3.5; // +3.5 East -> -3.5 West
    const y = 1.65 + Math.sin(angle) * 2.1; // 1.65 horizon -> 3.75 noon peak
    const z = 0.85 * Math.sin(angle); // tilts South (+z) at midday
    return { x, y, z, isDay: true, progress };
  }

  updateState({ pvKw = 0, pv1Kw = 0, pv2Kw = 0, loadKw = 0, gridKw = 0, evKw = 0, acKw = 0, cloudiness = 0, theme }) {
    this.state.pvKw = pvKw;
    this.state.pv1Kw = pv1Kw;
    this.state.pv2Kw = pv2Kw;
    this.state.loadKw = loadKw;
    this.state.gridKw = gridKw;
    this.state.evKw = evKw;
    this.state.acKw = acKw;
    this.state.cloudiness = cloudiness;
    if (theme) this.setTheme(theme);

    // 1. Realistic Sun Arc + Shadow Position + Cloudiness
    const sunPos = this.getSunArcPosition();
    this.sunBasePos = sunPos;
    this.sunLight.position.set(sunPos.x * 1.6, Math.max(3.5, sunPos.y * 2.3), sunPos.z * 2.2 + 2.5);

    const sunLevel = Math.min(1, pvKw / 4.5);
    const cloudDim = 1 - cloudiness * 0.55;
    this.sunLight.intensity = (sunPos.isDay ? 0.65 + sunLevel * 0.95 : 0.35) * cloudDim;
    this.sunCoreMat.emissiveIntensity = sunPos.isDay ? (0.55 + sunLevel * 0.85) * cloudDim : 0.2;
    this.sunCoreMat.color.setHex(sunPos.isDay ? 0xfbbf24 : 0xe2e8f0); // Moon tone at night
    this.sunRingMat.opacity = sunPos.isDay ? (0.15 + sunLevel * 0.35) * cloudDim : 0.08;

    // 2. Separate PV1 (East 5 panels) & PV2 (South 7 panels) Glow & Flow
    const eLevel = Math.min(1, pv1Kw / 2.2);
    const sLevel = Math.min(1, pv2Kw / 3.2);
    if (this.eastPanelMat) {
      this.eastPanelMat.emissiveIntensity = pv1Kw > 0.03 ? 0.15 + eLevel * 0.65 : 0.05;
    }
    if (this.southPanelMat) {
      this.southPanelMat.emissiveIntensity = pv2Kw > 0.03 ? 0.15 + sLevel * 0.65 : 0.05;
    }

    // Fallback if pv1/pv2 not provided separately (e.g. demo)
    const eastFlowKw = pv1Kw > 0 || pv2Kw > 0 ? pv1Kw : pvKw * 0.42;
    const southFlowKw = pv1Kw > 0 || pv2Kw > 0 ? pv2Kw : pvKw * 0.58;

    this.flowSolarEast.active = eastFlowKw > 0.03;
    this.flowSolarEast.direction = 1;
    this.flowSolarEast.speed = 0.25 + Math.min(0.85, eastFlowKw * 0.22);

    this.flowSolarSouth.active = southFlowKw > 0.03;
    this.flowSolarSouth.direction = 1;
    this.flowSolarSouth.speed = 0.25 + Math.min(0.85, southFlowKw * 0.18);

    // 3. Clouds opacity & color
    if (this.cloudMat) {
      this.cloudMat.opacity = sunPos.isDay ? 0.12 + cloudiness * 0.78 : 0.08;
      this.cloudMat.color.setHex(cloudiness > 0.5 ? 0xcbd5e1 : 0xffffff);
    }

    // House windows warm/cool glow
    const isNight = !sunPos.isDay || pvKw < 0.1;
    this.windowMat.color.setHex(isNight ? 0xfde68a : 0xbae6fd);
    this.windowMat.emissive.setHex(isNight ? 0xf59e0b : 0x38bdf8);
    this.windowMat.emissiveIntensity = Math.min(1.1, 0.25 + (loadKw / 5) * 0.75);

    // Grid <-> House flow (gridKw > 0 = Import from Grid -> House, < 0 = Export House -> Grid)
    const gridAbs = Math.abs(gridKw);
    const isExporting = gridKw < -0.04;
    const isImporting = gridKw > 0.04;
    this.flowGridHouse.active = isExporting || isImporting;
    this.flowGridHouse.direction = isImporting ? 1 : -1;
    this.flowGridHouse.speed = 0.25 + Math.min(0.85, gridAbs * 0.14);
    const gridColor = isExporting ? 0x10b981 : isImporting ? 0x6366f1 : 0x94a3b8;
    this.flowGridHouse.orbMat.color.setHex(gridColor);
    this.gridBeaconMat.color.setHex(gridColor);
    this.gridBeaconMat.emissive.setHex(gridColor);

    // Chint EV Charger flow
    const isEvCharging = evKw > 0.05;
    this.flowHouseEv.active = isEvCharging;
    this.flowHouseEv.direction = 1;
    this.flowHouseEv.speed = 0.35 + Math.min(0.8, evKw * 0.1);
    this.evLedMat.color.setHex(isEvCharging ? 0x2dd4bf : 0x94a3b8);
    this.evLedMat.emissive.setHex(isEvCharging ? 0x14b8a6 : 0x64748b);
    this.evLedMat.emissiveIntensity = isEvCharging ? 1.4 : 0.2;
    this.evHeadlightMat.emissiveIntensity = isEvCharging ? 1.3 : 0.45;
    this.evAuraMat.opacity = isEvCharging ? 0.32 : 0.0;

    // Carrier AC flow & LED
    const isAcRunning = acKw > 0.01;
    this.flowHouseAc.active = isAcRunning;
    this.flowHouseAc.direction = 1;
    this.flowHouseAc.speed = 0.3 + Math.min(0.7, acKw * 0.4);
    if (this.acLedMat) {
      this.acLedMat.emissiveIntensity = isAcRunning ? 1.35 : 0.25;
      this.acLedMat.color.setHex(isAcRunning ? 0x38bdf8 : 0x94a3b8);
    }
  }

  setTheme(theme) {
    this.state.theme = theme;
    const isDark = theme === 'dark';
    this.baseMat.color.setHex(isDark ? 0x1e293b : 0xf1f5f9);
    this.wallMat.color.setHex(isDark ? 0xe2e8f0 : 0xffffff);
    this.ambientLight.intensity = isDark ? 0.65 : 0.88;
    [this.flowSolarEast, this.flowSolarSouth, this.flowGridHouse, this.flowHouseEv, this.flowHouseAc].forEach((f) => {
      f.trackMat.color.setHex(isDark ? 0x334155 : 0xcbd5e1);
    });
  }

  bindEvents() {
    const dom = this.renderer.domElement;
    dom.style.cursor = 'grab';

    const onDown = (e) => {
      this.isDragging = true;
      dom.style.cursor = 'grabbing';
      const p = e.touches ? e.touches[0] : e;
      this.pointerStart = { x: p.clientX, y: p.clientY };
    };
    const onMove = (e) => {
      if (!this.isDragging) return;
      const p = e.touches ? e.touches[0] : e;
      const dx = p.clientX - this.pointerStart.x;
      const dy = p.clientY - this.pointerStart.y;
      this.pointerStart = { x: p.clientX, y: p.clientY };
      this.targetRotY = Math.max(-0.55, Math.min(0.55, this.targetRotY + dx * 0.006));
      this.targetRotX = Math.max(-0.18, Math.min(0.22, this.targetRotX + dy * 0.004));
    };
    const onUp = () => {
      this.isDragging = false;
      dom.style.cursor = 'grab';
    };

    dom.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);
  }

  handleResize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (!w || !h) return;
    const aspect = w / h;
    const frustum = 5.9;
    this.camera.left = (-frustum * aspect) / 2;
    this.camera.right = (frustum * aspect) / 2;
    this.camera.top = frustum / 2;
    this.camera.bottom = -frustum / 2;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  updateFlowOrbs(flow, t) {
    flow.orbs.forEach((orb) => {
      orb.mesh.visible = flow.active;
      if (!flow.active) return;
      let u = (t * flow.speed + orb.offset) % 1;
      if (flow.direction < 0) u = 1 - u;
      flow.curve.getPointAt(u, orb.mesh.position);
      const pulse = 0.85 + Math.sin(t * 6 + orb.offset * 10) * 0.22;
      orb.mesh.scale.setScalar(pulse);
    });
  }

  animate() {
    requestAnimationFrame(() => this.animate());
    const t = this.clock.getElapsedTime();

    // Gentle idle breathing + smooth drag orbit
    const idleY = Math.sin(t * 0.45) * 0.04;
    this.currentRotY += (this.targetRotY + idleY - this.currentRotY) * 0.07;
    this.currentRotX += (this.targetRotX - this.currentRotX) * 0.07;
    this.root.rotation.y = this.currentRotY;
    this.root.rotation.x = this.currentRotX;

    // Gentle sun hover along real-time solar arc + ring pulse
    const baseSun = this.sunBasePos || { x: 0.55, y: 3.05, z: -0.35 };
    this.sunGroup.position.set(baseSun.x, baseSun.y + Math.sin(t * 1.4) * 0.05, baseSun.z);
    this.sunRing.lookAt(this.camera.position);
    const ringScale = 1 + Math.sin(t * 2.2) * 0.08;
    this.sunRing.scale.setScalar(ringScale);

    // Drifting 3D clouds
    if (this.clouds) {
      this.clouds.forEach((c) => {
        const span = 5.4;
        const offset = ((t * c.userData.speed + c.userData.phase) % span) - span / 2;
        c.position.x = offset;
      });
    }

    // Charging EV aura pulse
    if (this.state.evKw > 0.05) {
      this.evAuraMat.opacity = 0.22 + Math.sin(t * 3.5) * 0.12;
    }

    // Spin Carrier AC fan when running
    if (this.acFan) {
      this.acFan.rotation.z -= this.state.acKw > 0.01 ? 0.14 : 0.015;
    }

    // Update 3D flowing orbs
    this.updateFlowOrbs(this.flowSolarEast, t);
    this.updateFlowOrbs(this.flowSolarSouth, t);
    this.updateFlowOrbs(this.flowGridHouse, t);
    this.updateFlowOrbs(this.flowHouseEv, t);
    this.updateFlowOrbs(this.flowHouseAc, t);

    this.renderer.render(this.scene, this.camera);
  }
}
