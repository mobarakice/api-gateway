# Load-test upstream (apigw.benchmarks.load.BenchUpstream) for performance/. Build the distribution first:
#   performance/gradlew-docker.sh :benchmarks:installDist
#   docker build -f performance/images/upstream.Dockerfile -t apigw-bench/upstream:local benchmarks/build/install
FROM eclipse-temurin:25-jre
COPY bench-upstream /opt/bench-upstream
USER 10001:10001
ENV JAVA_OPTS="-XX:+UseParallelGC -Xms512m -Xmx512m -XX:+AlwaysPreTouch"
EXPOSE 9000
ENTRYPOINT ["/opt/bench-upstream/bin/bench-upstream"]
