# Directing a character in games and CG

Start with the hardest action in the actual scene. Keep the actor, target, supporting surface and consequence readable at delivery size. Use only the checks relevant to the body and shot. For a still, assess visible pose and support only.

## Make the whole action work first

1. Name the decision and its visible cause. Block a continuous take through the old activity, weight shift, first contact, loaded pose, release and recovery. For a gesture without contact, substitute the change of intention and its aftermath. Give each transition a cause. Watch once with the face covered. The feet, pelvis, shoulders and hand path should still explain a physical action.
2. Pose from the support up. Establish the current foot or hand anchor, carry the pelvis toward it, rotate rib cage against hips, then solve the limbs. In a reach, let the shoulder blade travel before the elbow opens. Use fixed upper and lower segment lengths and a consistent bend side. If the target lies beyond their sum, move the base, take a step or miss. A straight line from shoulder to target hides a broken elbow.
3. Check the silhouette at the widest reach and the deepest compression. Leave a gap between face, prop and contact limb. For a high obstacle try an oblique or higher camera that exposes both sides of the landing. Stagger the near and far legs. If the brief fixes the camera, offset the actors or turn the object. Keep the same framing through the transfer. Let loose details settle after the torso.
4. Build time from movement. A loaded lift can pause under tension before the load rises. Compare the joint paths with a lighter lift. For a quick action leave a readable anticipation and recovery. Vary duration and spacing independently. Preserve the useful pose when reducing motion.

## Keep contact attached

- **Grasp.** Start open. Orient the wrist and shape the fingers to the object. Show a far finger behind, the object in the middle and a near finger in front, with contact on opposing surfaces or support underneath. Keep the grip at a fixed point in object space as the wrist turns. Check the gap at approach, first load and opening. For a claw or handle inspect the actual pad or striking face.
- **Transfer.** Keep one object. Establish the receiving grip before the first hand unloads. Hold both contacts visibly, then separate the releasing fingers and move the old hand clear. At a cut match positions, orientation, owner and screen direction. Withdraw the receiver before contact and during shared load. Preserve the current support until another one takes over, or show a physical drop.
- **Strike.** Derive the rendered tip, target and hit test from the same pose and clock. Test the swept path between updates. Latch one event at first contact, place the response on that object and clear the latch for the next swing. Inspect one frame before, at and after impact, a near miss and a repeated input. A highlight must agree with the visible contact.
- **Step.** For a heel-first walk, land the heel with toes up, roll the sole flat, then pivot over the ball as the heel rises. Use the active contact point as the rotation center. Preserve it in support coordinates while the root advances. Flex the swing knee and clear the toe. On a stop or turn, finish the load transfer before moving the planted foot. On landing separate first touch, knee compression, balance and control return. Adapt the support patch and order for other gaits or species.

## Layer the face over the action

Check which controls actually render. A head track proves only head direction. If the eyes are hidden, use shoulder direction, a hand pause or a change of stride to carry intent. For required facial detail use articulated controls or authored poses and disclose anything missing.

- Set a specific target. Shift the eyes, hold, then decide how much the head and chest follow. Counter-rotate in the sockets to maintain fixation as the head turns. Track a moving target smoothly. Reverse the cue. Inspect both pupils relative to the eye corners, especially the far eye at three-quarter view. Keep the iris scale stable while lids cover it. Place a blink where the thought changes, away from the only visible clue.

### Show the feeling before the character controls it

Choose one visible event and the exact instant the character understands it. Keep that cause in the eyeline. Hold the lens, framing, face proportions and starting activity constant across takes. Check three poses out of order with all labels hidden. An observer should be able to arrange them by what the character has just learned.

- **First impulse.** Let the eyes find the target. Show the spontaneous reaction clearly at playback size before introducing restraint. For pleasure, let the cheeks rise with the outer corners of the mouth. The lower lids gather below the irises. Give the emerging smile a readable beat. A polite smile that appears only at the end can erase the initial feeling.
- **Counteraction.** Give the character a reason to suppress the reaction. Hold warmth in the eyes and cheeks while the lips gently close and one corner briefly resists. Let the smile return in a smaller, uneven shape. Keep the gaze connected. Pinched inner brows, a falling chin and downturned corners together suggest distress. Check that restraint does not turn delight into grief.
- **Release.** For a genuine release of tension, establish the original tension in shoulders, jaw and breath. On recognition let the jaw unclench, the shoulders settle and the breath escape. Delay the softer smile. Preserve a different rhythm from suppression. During speech shape the syllables inside the expression.
- **Read it twice.** Watch once silently in the full composition. Then compare the impulse, interruption and residue at equal scale. Mask the mouth, then cover the eyes. If both takes read alike, change the timing or the conflicting muscle group. Preserve eye direction, head volume and the support poses already working. Keep these exercises out of the delivered scene.

## Evidence

Use a full-body view and a simultaneous detail from the same build. Track the same sole point against a seam during each support phase, including platform motion. Inspect three steady cycles, stopping and reversal. Compare near and far hands against actual surfaces. Recheck adjacent frames after repair. A controller flag, changing lowest vertex or progress bar cannot establish contact. Keep observations, interpretations and missing proof separate. Follow [world checks](./game-direction.md) for interactive scenes.

Further study: [character and gait comparisons](https://opengame.io/gcd), [whole-body gaze](https://graphics.cs.wisc.edu/Papers/2016/Pej16/thesis-pejsa-final.pdf#page=46), [lid shape and gaze](https://research.pixar.com/docs/2024.SiggraphTalks.HNSZ.pdf), [facial timing](https://blog.animschool.edu/2024/06/26/the-basics-of-facial-animation/), [eye and hand coordination](https://pubmed.ncbi.nlm.nih.gov/11517279/). No external assets or services are required.

### Keep one world target through the reaction

Assign a visible target and a single gaze track for both eyes. In a controller starting with `/* @agy-game */`, use `agyGame.gaze(target, head, travel)`. Each argument has x and y. Target and head are yaw and pitch in radians in the same axes. Travel is the nonnegative horizontal and vertical room for the iris center inside that socket. Apply the returned x/y locally. If limited, let the head catch up. Recompute after each turn and at the far eye. Keep the pupil inside the lid silhouette as it closes. During a directional cue let the head confirm the eyes, unless deception is explicitly requested. During suppression keep the established fixation and cheek lift while briefly restraining the mouth. Preserve the spontaneous flash of emotion and the full-body support poses. Watch the face without labels, then the entire action.

### Keep the contact visible when changing the face

Block the whole figure with the scenery in place before detailing the face. At each key pose check that the face clears foreground props, that the reaching hand meets its surface and that both legs read separately. If cramped, move the staging or camera before shrinking the character. Preserve a clear silhouette of the landing and enough floor for a fixed seam.

For a planar rig, use `agyGame.limb(root, target, upper, lower, bend)` inside a controller marked `/* @agy-game */`. Use one coordinate system, fixed positive segment lengths and a consistent bend sign (+1 or -1). Draw through the returned joint and end. If gap exceeds the contact tolerance, change the pelvis, shoulder or approach and solve again. Never extend a bone or attach a prop across a gap. During stance, pin the loaded heel in world space, roll about that contact, then pin the toe through push-off. Derive the ankle target from that pivot and boot angle. Move the pelvis over the planted leg before freeing the other foot. Keep the support point and the next step visible through reversal and interruption. A magnified inset must show the same solved pose.

### Build the stance from the floor

For walking in screen coordinates (y down), use `const {heel,toe,ankle}=agyGame.foot(rest,length,roll,facing)`. Pass the heel of the FLAT footprint in world units, length, roll in radians and facing +1 or -1. Keep rest fixed on the support throughout stance. Sweep roll from about -0.3 at heel strike to 0 at midstance, then +0.5 before lift. The toe anchors the last part. Solve hip to ankle with limb and draw the boot around the exact returned heel and toe. Keep both soles flat on stop with the feet separated. Turn a free foot first, replant and transfer weight before turning the other. Never mirror a loaded boot about its ankle. Use separate near and far silhouettes, a contact shadow under the loaded point and a persistent floor mark. If including a detail view, draw the same points with a second camera. Check the landing and reversal in both views.

### Let the eyes identify the event

For a turn use `const {head,iris}=agyGame.look(from,to,elapsedMs,travel)` with x/y yaw and pitch angles in radians, starting centered on from, and available iris travel in pixels. Eyes lead by 170 ms. Draw both head rotation and the residual iris offset. Maintain fixation across a blink. Keep the cue visible and unobstructed. For relief start with knitted brows and a held breath, then release the shoulders, soften the eyes on an exhale and smile late. For suppression flash genuine delight, hold cheek and lower lid lift while compressing the lips, then leak an uneven corner. Make each beat recognizable in a silent thumbnail. Avoid replacing the change of expression with a tint or a head turn.

### Make direction readable at delivery size

Check the face at the smallest intended viewing size, with all labels hidden. Compose closer if an iris move is lost. Show a neutral fixation, a distinct eye-only hold, then a clear change to the nose, jaw, ear and shoulder silhouette. For a decisive side cue, try 0.5–0.65 radians of target yaw with enough eye opening to see the far iris. Call look once per pose. Keep the target fixed as the head catches up and hold the confirmed direction through the decision. When reversing direction reflect the whole line of sight, including the far eye. Keep lids, brow release, cheek tension and lip compression distinct in each take.

Trace the object silhouette throughout a grip or transfer. Use opposing fingers with the payload visible between them. Stage the hand behind the identifying shape and keep fingertips in front at the contact points. Reserve room for the complete release and exit. During impact expose the actual contact for a readable beat, then recoil once. A fresh impact highlight should not outlive contact by more than the visible response.
