package com.cono.stonelamp

interface Platform {
    val name: String
}

expect fun getPlatform(): Platform
