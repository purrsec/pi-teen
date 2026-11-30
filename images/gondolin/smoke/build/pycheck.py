from z3 import *
from sympy import *
x = Int("x")
s = Solver()
s.add(x > 3, x < 5)
res = check(s)
assert res == sat, res
print("PY-OK", model(s)[x], sympify("1+1"))
