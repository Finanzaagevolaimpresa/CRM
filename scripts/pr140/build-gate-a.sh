#!/usr/bin/env bash
# Sourced in PR140 before any test service. The existing R05 recovery pair remains separate.
[[ "${BASH_SOURCE[0]}" != "$0" && "$head" == "${GATE_A_HEAD:?}" ]]
gate_r_dir="$RUNNER_TEMP/$prefix-private-return"
mkdir "$gate_r_dir"
gate_r_commit="$(python3 -B scripts/pr140/gate_a.py prepare)"
gate_r_tree="$(git rev-parse "$gate_r_commit^{tree}")"
git archive "$gate_r_commit" | tar -xf - -C "$gate_r_dir"
gate_r_image="fai-crm:gate-a-private-$gate_r_commit"
gate_pg="$(node -p 'require(process.argv[1]).postgres' "$evidence/gate-a-source.json")"
for key in postgres wordpress mysql; do
  ref="$(node -p 'require(process.argv[1])[process.argv[2]]' "$evidence/gate-a-source.json" "$key")"
  [[ "$ref" =~ @sha256:[a-f0-9]{64}$ ]]
  docker pull --platform linux/amd64 "$ref" >/dev/null
done

# Run the unchanged security gate in each source directory against its own lock.
audit_gate_source() {
  cmp "$1/package-lock.json" "$root/package-lock.json"
  cmp "$1/package.json" "$root/package.json"
  (cd "$1" && node --import "$root/node_modules/tsx/dist/loader.mjs" "$root/scripts/npm-audit-gate.ts")
}
audit_gate_source "$source_candidate"
audit_gate_source "$gate_r_dir"
build_gate_image() {
  docker build --platform linux/amd64 -f "$evidence/GateA.Dockerfile" \
    --build-arg SOURCE_COMMIT="$1" --build-arg SOURCE_TREE="$2" -t "$3" "$4"
}
build_gate_image "$head" "$tree" "$candidate_image" "$source_candidate"
build_gate_image "$gate_r_commit" "$gate_r_tree" "$gate_r_image" "$gate_r_dir"
gate_c_id="$(docker image inspect -f '{{.Id}}' "$candidate_image")"
gate_r_id="$(docker image inspect -f '{{.Id}}' "$gate_r_image")"
docker save "$candidate_image" "$gate_r_image" | gzip -1 > "$evidence/gate-a-images.tar.gz"
gate_pin="$(python3 -B scripts/pr140/gate_a.py seal "$gate_c_id" "$gate_r_id")"
[[ "$gate_pin" =~ ^[a-f0-9]{64}$ ]]
export GATE_A_SEAL="$gate_pin" GATE_A_C="$gate_c_id" GATE_A_R="$gate_r_id"
verify_gate_pair() {
  python3 -B scripts/pr140/gate_a.py verify "$gate_c_id" "$gate_r_id" "$gate_pin"
  [[ "$(docker image inspect -f '{{.Id}}' "$candidate_image")" == "$gate_c_id" ]]
  [[ "$(docker image inspect -f '{{.Id}}' "$gate_r_image")" == "$gate_r_id" ]]
}
verify_gate_pair
docker load --input "$evidence/gate-a-images.tar.gz" > "$evidence/gate-a-load.log"
verify_gate_pair
