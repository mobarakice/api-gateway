plugins {
    `java-test-fixtures`
    id("gw.java-conventions")
    id("gw.quality-conventions")
    id("gw.native-conventions")
}

dependencies {
    api(project(":gateway-core"))
    implementation(libs.slf4j.api)
    implementation(libs.jackson.databind)
    implementation(libs.caffeine)
    implementation(libs.re2j)
    testImplementation(libs.awaitility)
    testRuntimeOnly(project(":gateway-observability"))
}
