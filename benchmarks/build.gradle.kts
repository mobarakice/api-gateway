// JMH microbenchmarks. Not part of `build`'s test run; execute explicitly:
//   ./gradlew :benchmarks:jmh                                   all benchmarks, default settings
//   ./gradlew :benchmarks:jmh -Pjmh.args="RouterBenchmark -prof gc -f 1"
// Results: benchmarks/build/results/jmh/results.json. Numbers from the dev host are labelled as such.
//
// Load-test helpers for performance/ (never shipped):
//   ./gradlew :benchmarks:installDist        bench upstream distribution -> benchmarks/build/install/benchmarks
//   ./gradlew :benchmarks:benchFixtures      configs, keys, tokens -> performance/.local/fixtures (-Pbench.out=...)
plugins {
    id("gw.java-conventions")
    id("gw.quality-conventions")
    application
}

application {
    mainClass = "apigw.benchmarks.load.BenchUpstream"
    applicationName = "bench-upstream"
}

dependencies {
    implementation(project(":gateway-core"))
    implementation(project(":gateway-proxy"))
    implementation(project(":gateway-plugins"))
    implementation(project(":gateway-app"))
    implementation(project(":gateway-observability"))
    implementation(testFixtures(project(":gateway-plugins")))
    implementation(libs.jackson.databind)
    implementation(libs.jmh.core)
    annotationProcessor(libs.jmh.generator)
}

// JMH-generated sources trip Checkstyle/SpotBugs rules written for production code.
tasks.named("spotbugsMain") { enabled = false }
tasks.named<Checkstyle>("checkstyleMain") { exclude("**/jmh_generated/**") }

val resultsDir = layout.buildDirectory.dir("results/jmh")
tasks.register<JavaExec>("jmh") {
    description = "Runs JMH benchmarks (args via -Pjmh.args)."
    group = "benchmark"
    classpath = sourceSets.main.get().runtimeClasspath
    mainClass = "org.openjdk.jmh.Main"
    javaLauncher = javaToolchains.launcherFor(java.toolchain)
    val extra = providers.gradleProperty("jmh.args").map { it.split(" ").filter(String::isNotBlank) }
        .orElse(emptyList())
    val out = resultsDir
    argumentProviders.add(CommandLineArgumentProvider {
        extra.get() + listOf("-rf", "json", "-rff", out.get().file("results.json").asFile.absolutePath)
    })
    doFirst { out.get().asFile.mkdirs() }
}

tasks.register<JavaExec>("benchFixtures") {
    description = "Generates load-test fixtures (configs, JWT keys and tokens, API keys) for performance/."
    group = "benchmark"
    classpath = sourceSets.main.get().runtimeClasspath
    mainClass = "apigw.benchmarks.load.BenchFixtures"
    javaLauncher = javaToolchains.launcherFor(java.toolchain)
    val out = providers.gradleProperty("bench.out")
        .orElse(rootProject.layout.projectDirectory.dir("performance/.local/fixtures").asFile.absolutePath)
    val cidr = providers.gradleProperty("bench.allowCidr").orElse("10.89.0.0/16")
    argumentProviders.add(CommandLineArgumentProvider { listOf(out.get(), cidr.get()) })
}
