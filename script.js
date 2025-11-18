// Scene setup
let scene, camera, renderer, controls;
let currentLensIndex = 5; // Start met 0 sterkte
let lensStrengths = [-10, -8, -6, -4, -2, 0, +2, +4, +6, +8, +10];
let glasses = null;

// Post-processing voor bril effect
let renderTarget = null;
let postScene = null;
let postCamera = null;
let postQuad = null;

// Lens meshes voor positie berekening
let leftLensMesh = null;
let rightLensMesh = null;
// voeg een Y-offset (in pixels) voor de blur-centers toe zodat het masker omlaag kan schuiven
let lensCenterYOffset = -100; // verhoog deze waarde (pixels) om blur verder omlaag te schuiven

// NEW: multifocal state (global)
let multifocalOn = false;

// Mouse sensitivity settings
let mouseSensitivity = 0.002;

// Movement settings
const movementSpeed = 2.0;
const jumpForce = 8.0;
const gravity = 25.0;

// Initialize the scene
function init() {
    console.log('Initializing scene...');
    
    // Scene
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x87CEEB);
    scene.fog = new THREE.Fog(0x87CEEB, 20, 100);

    // Camera
    camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1000);
    camera.position.set(0, 1.6, 5);

    // Renderer
    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    document.getElementById('container').appendChild(renderer.domElement);

    // Setup post-processing voor bril effect
    setupBrilEffect();

    // Lighting
    setupLighting();
    
    // Create optiekwinkel
    createOptiekwinkel();
    
    // Controls
    setupControls();
    
    // Create glasses
    createGlasses();
    
    // Event listeners
    setupEventListeners();
    
    // Start animation
    animate();
    
    console.log('Scene initialized successfully');
}

function setupBrilEffect() {
    console.log('Setting up bril effect...');
    
    // Create render target
    renderTarget = new THREE.WebGLRenderTarget(window.innerWidth, window.innerHeight, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat
    });

    // Post scene
    postScene = new THREE.Scene();
    postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    // Simpele en werkende bril effect shader
    const brilEffectMaterial = new THREE.ShaderMaterial({
        uniforms: {
            tDiffuse: { value: null },
            strength: { value: 0.0 },
            resolution: { value: new THREE.Vector2(window.innerWidth, window.innerHeight) },
            // NOTE: initialize centers/radii in PIXELS (we update them every frame)
            leftCenter: { value: new THREE.Vector2(0.35 * window.innerWidth, 0.5 * window.innerHeight) },
            rightCenter: { value: new THREE.Vector2(0.65 * window.innerWidth, 0.5 * window.innerHeight) },
            leftRadius: { value: 0.15 * Math.min(window.innerWidth, window.innerHeight) },
            rightRadius: { value: 0.15 * Math.min(window.innerWidth, window.innerHeight) },
            // multifocal uniforms
            multifocalEnabled: { value: 0.0 },        // 0.0 = off, 1.0 = on
            innerRadiusRatio: { value: 0.5 },         // fraction of radius that is the "near/inner" zone
            innerStrengthMul: { value: 0.4 },         // multiplier for blur inside inner zone (smaller = sharper)
            outerStrengthMul: { value: 1.2 }          // multiplier for blur in outer zone (larger = more blur)
        },
        vertexShader: `
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = vec4(position, 1.0);
            }
        `,
        fragmentShader: `
            precision highp float;
            uniform sampler2D tDiffuse;
            uniform float strength;
            uniform vec2 resolution;
            uniform vec2 leftCenter;   // in pixels
            uniform vec2 rightCenter;  // in pixels
            uniform float leftRadius;  // in pixels
            uniform float rightRadius; // in pixels
            uniform float multifocalEnabled;
            uniform float innerRadiusRatio;
            uniform float innerStrengthMul;
            uniform float outerStrengthMul;
            varying vec2 vUv;

            // Simpele Gaussian blur (direction is in UV units)
            vec3 blur(sampler2D tex, vec2 uv, vec2 direction) {
                vec3 color = vec3(0.0);
                float total = 0.0;
                
                // 5-tap blur
                for(float i = -2.0; i <= 2.0; i++) {
                    float weight = 1.0;
                    vec2 offset = direction * i / resolution;
                    color += texture2D(tex, uv + offset).rgb * weight;
                    total += weight;
                }
                return color / total;
            }

            void main() {
                vec3 originalColor = texture2D(tDiffuse, vUv).rgb;
                vec3 finalColor = originalColor;

                // convert uv to pixel coordinates for accurate circular mask
                vec2 uvPx = vUv * resolution;

                // pixel-distances to lens centers
                float leftDistPx = length(uvPx - leftCenter);
                float rightDistPx = length(uvPx - rightCenter);

                bool inLeftLens = leftDistPx <= leftRadius;
                bool inRightLens = rightDistPx <= rightRadius;

                if (inLeftLens || inRightLens) {
                    float absStrength = abs(strength);
                    
                    if (absStrength > 0.0) {
                        // choose the radius and distance for the active lens
                        float distPx = inLeftLens ? leftDistPx : rightDistPx;
                        float radiusPx = inLeftLens ? leftRadius : rightRadius;

                        // normalized radius 0..1
                        float rNorm = distPx / radiusPx;

                        // compute multiplier based on multifocal setting
                        float strengthMul = 1.0;
                        if (multifocalEnabled > 0.5) {
                            // smooth transition around innerRadiusRatio
                            float t = smoothstep(innerRadiusRatio, min(innerRadiusRatio + 0.15, 1.0), rNorm);
                            strengthMul = mix(innerStrengthMul, outerStrengthMul, t);
                        }

                        // Bereken blur sterkte en pas multiplier toe
                        float blurStrength = absStrength * 0.8 * strengthMul;
                        
                        vec2 blurDirX = vec2(blurStrength, 0.0);
                        vec2 blurDirY = vec2(0.0, blurStrength);
                        
                        vec3 blurredX = blur(tDiffuse, vUv, blurDirX);
                        vec3 blurredY = blur(tDiffuse, vUv, blurDirY);
                        
                        finalColor = (blurredX + blurredY) * 0.5;
                        
                        if (absStrength > 6.0) {
                            blurredX = blur(tDiffuse, vUv, blurDirX * 1.5);
                            blurredY = blur(tDiffuse, vUv, blurDirY * 1.5);
                            finalColor = (blurredX + blurredY) * 0.5;
                        }
                        if (absStrength > 8.0) {
                            blurredX = blur(tDiffuse, vUv, blurDirX * 2.0);
                            blurredY = blur(tDiffuse, vUv, blurDirY * 2.0);
                            finalColor = (blurredX + blurredY) * 0.5;
                        }
                    }
                }
                gl_FragColor = vec4(finalColor, 1.0);
            }
        `,
        depthTest: false,
        depthWrite: false
    });

    const quadGeom = new THREE.PlaneGeometry(2, 2);
    postQuad = new THREE.Mesh(quadGeom, brilEffectMaterial);
    postScene.add(postQuad);

    console.log('Bril effect setup complete');
}

function setupLighting() {
    // Ambient light
    const ambientLight = new THREE.AmbientLight(0x404040, 0.6);
    scene.add(ambientLight);

    // Directional light (sun)
    const directionalLight = new THREE.DirectionalLight(0xffffff, 1);
    directionalLight.position.set(10, 10, 5);
    directionalLight.castShadow = true;
    directionalLight.shadow.mapSize.width = 2048;
    directionalLight.shadow.mapSize.height = 2048;
    scene.add(directionalLight);

    // Point lights for showroom
    const pointLight1 = new THREE.PointLight(0xffffee, 0.8, 20);
    pointLight1.position.set(0, 3, 0);
    scene.add(pointLight1);
}

function createOptiekwinkel() {
    console.log('Creating optiekwinkel...');
    
    // Floor
    const floorGeometry = new THREE.PlaneGeometry(50, 50);
    const floorMaterial = new THREE.MeshStandardMaterial({ 
        color: 0x808080,
        roughness: 0.8,
        metalness: 0.2
    });
    const floor = new THREE.Mesh(floorGeometry, floorMaterial);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    // Walls
    const wallMaterial = new THREE.MeshStandardMaterial({ 
        color: 0xf0f0f0,
        roughness: 0.7
    });

    // Back wall
    const backWall = new THREE.Mesh(new THREE.PlaneGeometry(50, 10), wallMaterial);
    backWall.position.set(0, 5, -25);
    backWall.receiveShadow = true;
    scene.add(backWall);

    // Side walls
    const leftWall = new THREE.Mesh(new THREE.PlaneGeometry(50, 10), wallMaterial);
    leftWall.rotation.y = Math.PI / 2;
    leftWall.position.set(-25, 5, 0);
    leftWall.receiveShadow = true;
    scene.add(leftWall);

    const rightWall = new THREE.Mesh(new THREE.PlaneGeometry(50, 10), wallMaterial);
    rightWall.rotation.y = -Math.PI / 2;
    rightWall.position.set(25, 5, 0);
    rightWall.receiveShadow = true;
    scene.add(rightWall);

    // Showcase counters
    const counterMaterial = new THREE.MeshStandardMaterial({ 
        color: 0x8B4513,
        roughness: 0.6,
        metalness: 0.3
    });

    // Main counter
    const counterGeometry = new THREE.BoxGeometry(8, 1, 2);
    const counter = new THREE.Mesh(counterGeometry, counterMaterial);
    counter.position.set(0, 0.5, -8);
    counter.castShadow = true;
    counter.receiveShadow = true;
    scene.add(counter);

    // Glass display on counter
    const glassDisplayGeometry = new THREE.BoxGeometry(6, 0.5, 1);
    const glassDisplayMaterial = new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        transmission: 0.9,
        transparent: true,
        opacity: 0.3,
        roughness: 0.1,
        metalness: 0
    });
    const glassDisplay = new THREE.Mesh(glassDisplayGeometry, glassDisplayMaterial);
    glassDisplay.position.set(0, 1.25, -8);
    scene.add(glassDisplay);

    // Chairs
    createChair(-2, 0, -6);
    createChair(2, 0, -6);

    // Mirrors
    const mirrorGeometry = new THREE.PlaneGeometry(4, 3);
    const mirrorMaterial = new THREE.MeshStandardMaterial({
        color: 0x888888,
        metalness: 0.9,
        roughness: 0.1
    });
    const mirror = new THREE.Mesh(mirrorGeometry, mirrorMaterial);
    mirror.position.set(0, 2, -24.9);
    scene.add(mirror);

    // Test objects at different distances
    createTestObjects();

    console.log('Optiekwinkel created successfully');
}

function createTestObjects() {
    // Objecten op verschillende afstanden
    const distances = [2, 5, 10, 20];
    const colors = [0xff4444, 0x44ff44, 0x4444ff, 0xffff44];
    
    distances.forEach((distance, index) => {
        const geometry = new THREE.IcosahedronGeometry(0.3, 1);
        const material = new THREE.MeshStandardMaterial({ 
            color: colors[index],
            roughness: 0.3,
            metalness: 0.1
        });
        const object = new THREE.Mesh(geometry, material);
        object.position.set(3, 1.6, -distance);
        object.castShadow = true;
        scene.add(object);

        // Text label
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        canvas.width = 256;
        canvas.height = 128;
        context.fillStyle = 'white';
        context.font = 'bold 32px Arial';
        context.fillText(`${distance}m`, 10, 45);
        context.font = '20px Arial';
        context.fillText('Test scherpte', 10, 75);
        
        const texture = new THREE.CanvasTexture(canvas);
        const labelMaterial = new THREE.SpriteMaterial({ map: texture });
        const label = new THREE.Sprite(labelMaterial);
        label.position.set(3, 2.5, -distance);
        label.scale.set(3, 1.5, 1);
        scene.add(label);
    });

    // Tekst op de muur
    const wallTextCanvas = document.createElement('canvas');
    const wallTextContext = wallTextCanvas.getContext('2d');
    wallTextCanvas.width = 512;
    wallTextCanvas.height = 128;
    wallTextContext.fillStyle = 'black';
    wallTextContext.font = 'bold 48px Arial';
    wallTextContext.fillText('LEES DEZE TEKST', 10, 50);
    wallTextContext.font = '24px Arial';
    wallTextContext.fillText('Alleen wazig in bril', 10, 90);
    
    const wallTexture = new THREE.CanvasTexture(wallTextCanvas);
    const wallMaterial = new THREE.MeshBasicMaterial({ map: wallTexture });
    const wallText = new THREE.Mesh(new THREE.PlaneGeometry(6, 1.5), wallMaterial);
    wallText.position.set(0, 3, -24.8);
    scene.add(wallText);
}

function createChair(x, y, z) {
    const chairMaterial = new THREE.MeshStandardMaterial({ color: 0x2F4F4F });
    
    // Chair base
    const base = new THREE.Mesh(new THREE.BoxGeometry(1, 0.1, 1), chairMaterial);
    base.position.set(x, y + 0.55, z);
    scene.add(base);

    // Chair legs
    const legGeometry = new THREE.CylinderGeometry(0.05, 0.05, 0.5);
    for (let i = -0.4; i <= 0.4; i += 0.8) {
        for (let j = -0.4; j <= 0.4; j += 0.8) {
            const leg = new THREE.Mesh(legGeometry, chairMaterial);
            leg.position.set(x + i, y + 0.25, z + j);
            scene.add(leg);
        }
    }

    // Chair back
    const back = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.1), chairMaterial);
    back.position.set(x, y + 1.05, z - 0.45);
    scene.add(back);
}

function createGlasses() {
    console.log('Creating glasses...');
    
    if (glasses) {
        camera.remove(glasses);
    }

    const glassesGroup = new THREE.Group();

    // Frame
    const frameMaterial = new THREE.MeshStandardMaterial({ 
        color: 0x1a1a1a,
        metalness: 0.8,
        roughness: 0.2
    });

    // Bridge
    const bridgeGeometry = new THREE.TorusGeometry(0.3, 0.05, 8, 20);
    const bridge = new THREE.Mesh(bridgeGeometry, frameMaterial);
    bridge.rotation.x = Math.PI / 2;
    glassesGroup.add(bridge);

    // Left frame
    const leftFrameGeometry = new THREE.TorusGeometry(1.1, 0.08, 8, 30);
    const leftFrame = new THREE.Mesh(leftFrameGeometry, frameMaterial);
    leftFrame.position.set(-1.35, 0, 0);
    glassesGroup.add(leftFrame);

    // Right frame
    const rightFrameGeometry = new THREE.TorusGeometry(1.1, 0.08, 8, 30);
    const rightFrame = new THREE.Mesh(rightFrameGeometry, frameMaterial);
    rightFrame.position.set(1.35, 0, 0);
    glassesGroup.add(rightFrame);

    // Lens material - transparant
    const lensMaterial = new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        transmission: 0.95,
        transparent: true,
        opacity: 0.1,
        roughness: 0.1,
        metalness: 0,
        ior: 1.5
    });

    // Left lens
    const leftLensGeometry = new THREE.CircleGeometry(1.1, 32);
    const leftLens = new THREE.Mesh(leftLensGeometry, lensMaterial);
    leftLens.position.set(-1.35, 0, 0.04);
    leftLens.rotation.y = Math.PI;
    glassesGroup.add(leftLens);

    // Right lens
    const rightLensGeometry = new THREE.CircleGeometry(1.1, 32);
    const rightLens = new THREE.Mesh(rightLensGeometry, lensMaterial);
    rightLens.position.set(1.35, 0, 0.04);
    rightLens.rotation.y = Math.PI;
    glassesGroup.add(rightLens);

    // Ensure bounding spheres exist so we can compute accurate radii later
    if (leftLens.geometry) leftLens.geometry.computeBoundingSphere();
    if (rightLens.geometry) rightLens.geometry.computeBoundingSphere();

    // Store references voor lens positie berekening
    leftLensMesh = leftLens;
    rightLensMesh = rightLens;

    // Position glasses in front of camera
    glassesGroup.position.set(0, -0.15, -1.5);
    glassesGroup.rotation.y = Math.PI;

    // Add glasses to camera
    camera.add(glassesGroup);
    glasses = glassesGroup;

    console.log('Glasses created successfully');
}

function setupControls() {
    console.log('Setting up controls...');
    
    // Use standard PointerLockControls
    controls = new THREE.PointerLockControls(camera, document.body);
    scene.add(controls.getObject());

    // Pointer lock
    const instructions = document.getElementById('instructions');
    const container = document.getElementById('container');

    container.addEventListener('click', function() {
        console.log('Requesting pointer lock...');
        controls.lock();
    });

    controls.addEventListener('lock', function() {
        console.log('Pointer locked');
        instructions.style.display = 'none';
    });

    controls.addEventListener('unlock', function() {
        console.log('Pointer unlocked');
        instructions.style.display = 'block';
    });

    console.log('Controls setup complete');
}

function setupEventListeners() {
    console.log('Setting up event listeners...');
    
    window.addEventListener('resize', onWindowResize, false);

    // Movement controls
    const moveState = {
        forward: false,
        backward: false,
        left: false,
        right: false,
        jump: false
    };

    let canJump = true;
    let velocityY = 0;
    let isOnFloor = true;

    document.addEventListener('keydown', function(event) {
        switch (event.code) {
            case 'KeyW': moveState.forward = true; break;
            case 'KeyS': moveState.backward = true; break;
            case 'KeyA': moveState.left = true; break;
            case 'KeyD': moveState.right = true; break;
            case 'Space': 
                if (canJump && isOnFloor) {
                    velocityY = jumpForce;
                    canJump = false;
                    isOnFloor = false;
                }
                break;
        }
    });

    document.addEventListener('keyup', function(event) {
        switch (event.code) {
            case 'KeyW': moveState.forward = false; break;
            case 'KeyS': moveState.backward = false; break;
            case 'KeyA': moveState.left = false; break;
            case 'KeyD': moveState.right = false; break;
            case 'Space': canJump = true; break;
        }
    });

    // Animation loop for movement
    const velocity = new THREE.Vector3();
    const direction = new THREE.Vector3();
    const clock = new THREE.Clock();

    function movePlayer() {
        if (controls.isLocked === true) {
            const deltaTime = Math.min(clock.getDelta(), 0.1);

            // Apply gravity
            if (!isOnFloor) {
                velocityY -= gravity * deltaTime;
                camera.position.y += velocityY * deltaTime;
                
                // Check if back on floor
                if (camera.position.y <= 1.6) {
                    camera.position.y = 1.6;
                    velocityY = 0;
                    isOnFloor = true;
                }
            }
            
            // Movement damping
            velocity.x -= velocity.x * 5.0 * deltaTime;
            velocity.z -= velocity.z * 5.0 * deltaTime;

            direction.z = Number(moveState.forward) - Number(moveState.backward);
            direction.x = Number(moveState.right) - Number(moveState.left);
            direction.normalize();

            if (moveState.forward || moveState.backward) {
                velocity.z -= direction.z * movementSpeed * 10.0 * deltaTime;
            }
            if (moveState.left || moveState.right) {
                velocity.x -= direction.x * movementSpeed * 10.0 * deltaTime;
            }

            controls.moveRight(-velocity.x * deltaTime);
            controls.moveForward(-velocity.z * deltaTime);
        }
    }

    // Add movement to animation loop
    const originalAnimate = animate;
    animate = function() {
        movePlayer();
        originalAnimate();
    };

    console.log('Event listeners setup complete');
}

function onWindowResize() {
    console.log('Window resized');
    
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);

    // Update render target
    if (renderTarget) {
        renderTarget.setSize(window.innerWidth, window.innerHeight);
    }

    // Update resolution in shader
    if (postQuad && postQuad.material.uniforms.resolution) {
        postQuad.material.uniforms.resolution.value.set(window.innerWidth, window.innerHeight);
    }
}

function nextLens() {
    currentLensIndex = (currentLensIndex + 1) % lensStrengths.length;
    updateLensEffect();
    updateLensInfo();
}

function updateLensEffect() {
    const strength = lensStrengths[currentLensIndex];
    console.log('Updating lens effect to strength:', strength);
    
    // Update shader uniform (if material beschikbaar)
    if (postQuad && postQuad.material && postQuad.material.uniforms) {
        if ('strength' in postQuad.material.uniforms) {
            postQuad.material.uniforms.strength.value = strength;
        }

        // Adjust multifocal multipliers a bit based on absolute strength so effect scales naturally
        const absS = Math.abs(strength);
        const innerMul = Math.max(0.15, 0.4 - (absS / 50.0)); // inner zone slightly sharper for stronger prescriptions
        const outerMul = 1.0 + (absS / 25.0);                 // outer zone grows with strength
        const innerRatio = 0.45; // default inner radius ratio (can be exposed later)

        if ('innerStrengthMul' in postQuad.material.uniforms) postQuad.material.uniforms.innerStrengthMul.value = innerMul;
        if ('outerStrengthMul' in postQuad.material.uniforms) postQuad.material.uniforms.outerStrengthMul.value = outerMul;
        if ('innerRadiusRatio' in postQuad.material.uniforms) postQuad.material.uniforms.innerRadiusRatio.value = innerRatio;
    }
    
    // update info text immediately
    updateLensInfo();
}

function updateLensInfo() {
    const strength = lensStrengths[currentLensIndex];
    let description = "";
    
    if (strength === 0) {
        description = " (Perfect scherp in bril)";
    } else if (strength > 0) {
        description = ` (Wazig in bril - sterkte +${strength})`;
    } else {
        description = ` (Wazig in bril - sterkte ${strength})`;
    }
    
    document.getElementById('lensInfo').textContent = 
        `Huidige sterkte: ${strength >= 0 ? '+' : ''}${strength}${description}`;
}

function updateLensProjection() {
    if (!leftLensMesh || !rightLensMesh || !postQuad) return;

    const tmpV = new THREE.Vector3();

    // canvas size in pixels
    const w = renderer.domElement.width || window.innerWidth;
    const h = renderer.domElement.height || window.innerHeight;
    const minWH = Math.min(w, h);

    // LEFT center in pixels
    leftLensMesh.getWorldPosition(tmpV);
    tmpV.project(camera);
    const leftCx = (tmpV.x * 0.5 + 0.5) * w;
    // voeg Y-offset toe (positief schuift de blur naar beneden op het scherm)
    const leftCy = ((-tmpV.y * 0.5 + 0.5) * h) + lensCenterYOffset;
    postQuad.material.uniforms.leftCenter.value.set(leftCx, leftCy);

    // RIGHT center in pixels
    rightLensMesh.getWorldPosition(tmpV);
    tmpV.project(camera);
    const rightCx = (tmpV.x * 0.5 + 0.5) * w;
    const rightCy = ((-tmpV.y * 0.5 + 0.5) * h) + lensCenterYOffset;
    postQuad.material.uniforms.rightCenter.value.set(rightCx, rightCy);

    // LEFT radius: project local edge point using boundingSphere.radius
    let leftRadiusPx = 0.0;
    if (leftLensMesh.geometry && leftLensMesh.geometry.boundingSphere) {
        const localR = leftLensMesh.geometry.boundingSphere.radius;
        const edgeLocal = new THREE.Vector3(localR, 0, 0);
        leftLensMesh.localToWorld(edgeLocal);
        edgeLocal.project(camera);
        const edgePxX = (edgeLocal.x * 0.5 + 0.5) * w;
        const edgePxY = (-edgeLocal.y * 0.5 + 0.5) * h;
        leftRadiusPx = Math.hypot(edgePxX - leftCx, edgePxY - (leftCy - lensCenterYOffset)); // let op: gebruik basis center zonder offset voor afstand calc
    } else {
        // fallback: use normalized radius scaled to screen
        let r = postQuad.material.uniforms.leftRadius.value;
        if (r <= 1.0) r = r * minWH;
        leftRadiusPx = r;
    }
    postQuad.material.uniforms.leftRadius.value = leftRadiusPx;

    // RIGHT radius: same
    let rightRadiusPx = 0.0;
    if (rightLensMesh.geometry && rightLensMesh.geometry.boundingSphere) {
        const localR = rightLensMesh.geometry.boundingSphere.radius;
        const edgeLocal = new THREE.Vector3(localR, 0, 0);
        rightLensMesh.localToWorld(edgeLocal);
        edgeLocal.project(camera);
        const edgePxX = (edgeLocal.x * 0.5 + 0.5) * w;
        const edgePxY = (-edgeLocal.y * 0.5 + 0.5) * h;
        rightRadiusPx = Math.hypot(edgePxX - rightCx, edgePxY - (rightCy - lensCenterYOffset));
    } else {
        let r = postQuad.material.uniforms.rightRadius.value;
        if (r <= 1.0) r = r * minWH;
        rightRadiusPx = r;
    }
    postQuad.material.uniforms.rightRadius.value = rightRadiusPx;

    // update resolution uniform
    if (postQuad.material.uniforms.resolution) postQuad.material.uniforms.resolution.value.set(w, h);
}

function animate() {
    requestAnimationFrame(animate);

    // Update lens projection elke frame
    updateLensProjection();

    // Render scene to render target
    renderer.setRenderTarget(renderTarget);
    renderer.render(scene, camera);
    
    // Zorg dat shader tDiffuse actueel is en dat sterkte uniform elk frame up-to-date is
    if (postQuad && postQuad.material && postQuad.material.uniforms) {
        postQuad.material.uniforms.tDiffuse.value = renderTarget.texture;
        // always ensure the shader has the current strength (in case changed elsewhere)
        if ('strength' in postQuad.material.uniforms) {
            postQuad.material.uniforms.strength.value = lensStrengths[currentLensIndex];
        }
    }
    
    // Render post-processing to screen (bril effect)
    renderer.setRenderTarget(null);
    renderer.render(postScene, postCamera);
}

// Add sensitivity controls
function addSensitivityControls() {
    const ui = document.getElementById('ui');
    
    const sensitivityDiv = document.createElement('div');
    sensitivityDiv.style.marginTop = '10px';
    sensitivityDiv.innerHTML = `
        <div style="margin-bottom: 10px;">
            <label style="color: white; font-size: 14px;">Muisgevoeligheid: ${(mouseSensitivity * 1000).toFixed(1)}</label>
        </div>
        <div>
            <label style="color: white; font-size: 14px;">Loopsnelheid: ${movementSpeed.toFixed(1)}</label>
        </div>
    `;
    ui.appendChild(sensitivityDiv);
}

// Add toggle function for multifocal mode
function toggleMultifocal() {
    multifocalOn = !multifocalOn;
    if (postQuad && postQuad.material && postQuad.material.uniforms && 'multifocalEnabled' in postQuad.material.uniforms) {
        postQuad.material.uniforms.multifocalEnabled.value = multifocalOn ? 1.0 : 0.0;
    }
    // Update UI button text if present
    const btn = document.getElementById('multifocalBtn');
    if (btn) btn.textContent = `Multifocaal: ${multifocalOn ? 'Aan' : 'Uit'}`;
    console.log('Multifocal mode ->', multifocalOn);
}
// Expose to global so HTML onclick can call it
window.toggleMultifocal = toggleMultifocal;

// Start the application
console.log('Starting application...');
init();
addSensitivityControls();
console.log('Application started successfully');