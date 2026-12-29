.PHONY: build web server run test test-go test-web e2e bench clean

build: web server

web:
	cd web && npm ci && npm run build
	rm -rf internal/webui/dist && mkdir -p internal/webui/dist && touch internal/webui/dist/.gitkeep
	cp -R web/out/. internal/webui/dist/

server:
	go build -p 3 -trimpath -o bin/vaultspace ./cmd/vaultspace

run: build
	./bin/vaultspace

test: test-go test-web

test-go:
	go vet ./...
	go test -race -p 3 -timeout 20m ./...

test-web:
	cd web && npm run typecheck && npm test

e2e: build
	cd web && npm run e2e

bench:
	cd web && npm run bench

clean:
	rm -rf bin web/.next web/out
